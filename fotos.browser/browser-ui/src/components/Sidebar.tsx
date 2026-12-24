import { useEffect, useState, useRef, useCallback } from 'react';
import { FolderOpen, SlidersHorizontal, ChevronDown, Trash2, Check, Link, Compass, Settings } from 'lucide-react';
import type { FotosSettings, StorageMode, DisplaySettings, PhotoEntry } from '@/types/fotos';
import type { FotosModel } from '@/lib/onecore-boot';
import type { FaceClusterSummary, SimilarFaceMatch } from '@/lib/cluster-gallery';
import type { FotosCollectionSummary } from '@/lib/fotosCollections';
import type { FotosHistoryBranchNode } from '@/lib/fotosHistorySettings';
import { useDeviceSettings, type FotosDeviceSettings } from '@/hooks/useDeviceSettings';
import { ConnectionInfoSyncSettings } from '@vger/vger.ui/components/device/ConnectionInfoSyncSettings';
import { RefinioReleasesPanel } from '@vger/vger.ui/components/settings/RefinioReleasesPanel';
import { writeStoredSidebarTab } from '@/lib/authFlowState';
import { FotosSettings as FotosSettingsPanel } from './FotosSettings';
import { AmazonDataSettings } from './AmazonDataSettings';
import { FotosTestRunnerPanel } from './FotosTestRunnerPanel';
import { InlineRenameField } from './InlineRenameField';
import { LLMComparisonPanel } from './LLMComparisonPanel';
import { ShareWithField, type SharePeerOption } from './ShareWithField';
import type { ManagedFolder } from '@/hooks/useFolderAccess';
import { ShareInviteCard } from './ShareInviteCard';
import { ReceiveInvitation } from './ReceiveInvitation';
import type {ReceivedFotosShareScope} from '@refinio/fotos.core/received-shares';
import {BrowseControls, ControlPaneHeader} from './ControlPaneHeader';
import {SkinSwitcher} from './SkinSwitcher';

export type SidebarTab = 'browse' | 'sharing' | 'settings';

interface SidebarProps {
    active?: boolean;
    onOpenGalleryInvitation: (url: string) => void;
    activeTab: SidebarTab;
    onTabChange: (tab: SidebarTab) => void;
    openRequest?: number;
    tags: [string, number][];
    activeTag: string | null;
    onTagClick: (tag: string | null) => void;
    browseSummary: string;
    searchQuery: string;
    onSearchChange: (query: string) => void;
    searchResultCount: number;
    searchTotalCount: number;
    settings: FotosSettings;
    acceptSharing: boolean;
    onUpdateStorage: (updates: Partial<FotosSettings['storage']>) => void;
    onUpdateDisplay: (updates: Partial<DisplaySettings>) => void;
    onUpdateDeviceName: (name: string) => void;
    onUpdateAnalysis: (updates: Partial<FotosSettings['analysis']>) => void;
    onAcceptSharingChange: (enabled: boolean) => void;
    historyEnabled: boolean;
    historyReady: boolean;
    historyCurrentEventId: string;
    historyBranchTree: FotosHistoryBranchNode[];
    historyVisibleEntryCount: number;
    historyBranchCount: number;
    onHistoryEnabledChange: (enabled: boolean) => void;
    onHistoryNavigate: (eventId: string) => void;
    onHistoryDelete: (eventId: string) => void;
    currentFolderName?: string | null;
    folderName?: string | null;
    folders?: ManagedFolder[];
    onOpenFolder?: () => void;
    onSelectFolder?: (folderId: string) => void;
    onToggleFolderSelected?: (folderId: string) => void;
    onRemoveFolder?: (folderId: string) => void;
    onRescan?: () => void;
    onReanalyze?: () => void;
    canClaimAuthorshipOnIngest: boolean;
    claimAuthorshipOnIngest: boolean;
    onClaimAuthorshipOnIngestChange: (enabled: boolean) => void;
    llmComparisonPhoto?: PhotoEntry | null;
    llmComparisonPhotoLabel?: string;
    faceSearchActive?: boolean;
    onClearFaceSearch?: () => void;
    fotosModel?: FotosModel | null;
    mobile?: boolean;
    galleryMode: 'images' | 'clusters';
    onGalleryModeChange: (mode: 'images' | 'clusters') => void;
    identityReady: boolean;
    identityLabel?: string | null;
    backgroundStatus?: string | null;
    onOpenShortcuts: () => void;
    onClose?: () => void;
    collections: FotosCollectionSummary[];
    activeCollectionId: string | null;
    onCollectionSelect: (collectionId: string | null) => void;
    selectedClusterIds: string[];
    onToggleSelectedCluster: (clusterId: string) => void;
    onRenameCollection: (collectionId: string, name: string) => void;
    onDeleteCollection: (collectionId: string) => void;
    clusters: FaceClusterSummary[];
    allClusters: FaceClusterSummary[];
    people: FaceClusterSummary[];
    groups: FaceClusterSummary[];
    similarFaces: SimilarFaceMatch[];
    searchClusters: FaceClusterSummary[];
    activeClusterId: string | null;
    onClusterSelect: (clusterId: string | null) => void;
    getFileUrl: (relativePath: string) => Promise<string>;
    onAssociateFaceWithCluster: (photoHash: string, faceIndex: number, clusterId: string) => void;
    onSeparatePersonGroup: (personId: string) => void;
    onOpenSimilarFace: (match: SimilarFaceMatch) => void;
    onDeletePhoto: (hash: string) => void;
    onRenameFace: (clusterId: string, name: string) => Promise<void> | void;
    onDeleteFace: (clusterId: string) => void;
    galleryShareInvite?: {
        url: string;
        pin: string;
        sharedCount?: number;
        payload: {
            expiresAt: string;
        };
    } | null;
    creatingGalleryShareInvite?: boolean;
    onCreateGalleryShareInvite?: () => Promise<void> | void;
    onRevokeGalleryShareInvite?: () => void;
    sharePeerOptions: SharePeerOption[];
    gallerySharePersonIds: string[];
    collectionSharePersonIds: Record<string, string[]>;
    clusterSharePersonIds: Record<string, string[]>;
    receivedShareScopes: ReceivedFotosShareScope[];
    onGalleryShareChange: (personIds: string[]) => Promise<void> | void;
    onCollectionShareChange: (collectionId: string, personIds: string[]) => Promise<void> | void;
    onClusterShareChange: (clusterId: string, personIds: string[]) => Promise<void> | void;
    onClusterContextMenu?: (cluster: FaceClusterSummary, event: React.MouseEvent | React.TouchEvent) => void;
    onCollectionContextMenu?: (collection: FotosCollectionSummary, event: React.MouseEvent | React.TouchEvent) => void;
    showOnboarding?: boolean;
    onDismissOnboarding?: () => void;
}

export function Sidebar({
    active = true,
    onOpenGalleryInvitation,
    activeTab,
    onTabChange,
    openRequest = 0,
    tags, activeTag, onTagClick,
    browseSummary, searchQuery, onSearchChange, searchResultCount, searchTotalCount,
    settings, acceptSharing, onUpdateStorage, onUpdateDisplay, onUpdateDeviceName, onUpdateAnalysis,
    historyEnabled, historyReady, historyCurrentEventId, historyBranchTree,
    historyVisibleEntryCount, historyBranchCount,
    onHistoryEnabledChange, onHistoryNavigate, onHistoryDelete, currentFolderName,
    folderName, folders, onOpenFolder, onSelectFolder, onToggleFolderSelected, onRemoveFolder, onRescan, onReanalyze,
    canClaimAuthorshipOnIngest, claimAuthorshipOnIngest, onClaimAuthorshipOnIngestChange,
    llmComparisonPhoto, llmComparisonPhotoLabel,
    faceSearchActive, onClearFaceSearch,
    fotosModel,
    mobile,
    galleryMode, onGalleryModeChange,
    identityReady, identityLabel, backgroundStatus, onOpenShortcuts, onClose,
    collections,
    activeCollectionId,
    onCollectionSelect,
    selectedClusterIds,
    onToggleSelectedCluster,
    onRenameCollection,
    onDeleteCollection,
    clusters, people, groups,
    allClusters,
    similarFaces, searchClusters,
    activeClusterId, onClusterSelect,
    getFileUrl,
    onAssociateFaceWithCluster,
    onSeparatePersonGroup,
    onOpenSimilarFace,
    onDeletePhoto,
    onRenameFace,
    onDeleteFace,
    galleryShareInvite,
    creatingGalleryShareInvite,
    onCreateGalleryShareInvite,
    onRevokeGalleryShareInvite,
    sharePeerOptions,
    gallerySharePersonIds,
    collectionSharePersonIds,
    clusterSharePersonIds,
    receivedShareScopes,
    onGalleryShareChange,
    onCollectionShareChange,
    onClusterShareChange,
    onAcceptSharingChange,
    onCollectionContextMenu,
    showOnboarding,
    onDismissOnboarding,
}: SidebarProps) {
    const tab = activeTab;
    const setTab = onTabChange;
    const [mobileSheetState, setMobileSheetState] = useState<'collapsed' | 'half' | 'full'>('collapsed');

    const startYRef = useRef(0);
    const startStateRef = useRef<'collapsed' | 'half' | 'full'>('collapsed');

    const handleTouchStart = useCallback((e: React.TouchEvent) => {
        const touch = e.touches[0];
        if (!touch) return;
        startYRef.current = touch.clientY;
        startStateRef.current = mobileSheetState;
    }, [mobileSheetState]);

    const handleTouchEnd = useCallback((e: React.TouchEvent) => {
        const touch = e.changedTouches[0];
        if (!touch) return;
        const deltaY = touch.clientY - startYRef.current;
        const threshold = 50; // 50px threshold

        if (deltaY < -threshold) {
            // Dragged up
            if (startStateRef.current === 'collapsed') {
                setMobileSheetState('half');
            } else if (startStateRef.current === 'half') {
                setMobileSheetState('full');
            }
        } else if (deltaY > threshold) {
            // Dragged down
            if (startStateRef.current === 'full') {
                setMobileSheetState('half');
            } else if (startStateRef.current === 'half') {
                setMobileSheetState('collapsed');
            }
        }
    }, []);

    const handleTabClick = useCallback((t: SidebarTab) => {
        if (mobileSheetState === 'collapsed') {
            setTab(t);
            setMobileSheetState('half');
        } else if (tab === t) {
            setMobileSheetState('collapsed');
        } else {
            setTab(t);
        }
    }, [tab, mobileSheetState]);

    useEffect(() => {
        if (tab !== 'sharing') writeStoredSidebarTab(tab);
    }, [tab]);

    useEffect(() => {
        if (openRequest > 0 && mobile) setMobileSheetState('half');
    }, [mobile, openRequest]);

    const [landscape, setLandscape] = useState(() => window.matchMedia('(orientation: landscape)').matches);
    useEffect(() => {
        const query = window.matchMedia('(orientation: landscape)');
        const update = () => setLandscape(query.matches);
        query.addEventListener('change', update);
        return () => query.removeEventListener('change', update);
    }, []);
    const panelActive = active && (!mobile || landscape || mobileSheetState !== 'collapsed');

    // Mobile: inline panel, no overlay/drawer
    if (mobile) {
        return (
            <>
                {/* Backdrop for mobile bottom sheet */}
                {mobileSheetState !== 'collapsed' && (
                    <div 
                        className="fixed inset-0 z-45 bg-scrim backdrop-blur-sm transition-opacity duration-300 landscape:hidden"
                        onClick={() => setMobileSheetState('collapsed')}
                    />
                )}

                {/* Floating Onboarding Tooltip for mobile portrait tabs */}
                {showOnboarding && mobileSheetState === 'collapsed' && (
                    <div className="fixed bottom-16 left-4 right-4 bg-accent text-ink-on-accent p-3 rounded-lg shadow-float z-50 landscape:hidden animate-[viewFadeIn_300ms_ease]">
                        <div className="flex items-start justify-between gap-2">
                            <div>
                                <p className="font-semibold text-xs mb-0.5">📂 Mobile Navigation</p>
                                <p className="text-xs opacity-90 leading-tight">Tap Browse or Settings at the bottom to explore features.</p>
                            </div>
                            <button type="button" onClick={onDismissOnboarding} className="opacity-70 hover:opacity-100 text-xs font-bold shrink-0">✕</button>
                        </div>
                    </div>
                )}

                {/* Floating bottom tab bar (mobile portrait only) */}
                <div className="fixed bottom-0 left-0 right-0 h-14 bg-panel/95 backdrop-blur-md border-t border-line-subtle z-50 flex justify-around items-center px-4 landscape:hidden">
                    <TabBtnIcon active={tab === 'browse' && mobileSheetState !== 'collapsed'} onClick={() => handleTabClick('browse')} label="Browse" icon="browse" />
                    <TabBtnIcon active={tab === 'sharing' && mobileSheetState !== 'collapsed'} onClick={() => handleTabClick('sharing')} label="Sharing" icon="sharing" />
                    <TabBtnIcon active={tab === 'settings' && mobileSheetState !== 'collapsed'} onClick={() => handleTabClick('settings')} label="Settings" icon="settings" />
                </div>

                <aside 
                    className={`
                        fixed bottom-14 left-0 right-0 bg-panel border-t border-line-subtle rounded-t-2xl z-40 transition-all duration-300 ease-out flex flex-col
                        landscape:static landscape:w-64 landscape:h-full landscape:border-t-0 landscape:border-l landscape:rounded-none landscape:translate-y-0 landscape:opacity-100 landscape:pointer-events-auto
                        ${mobileSheetState === 'collapsed'
                            ? 'h-0 border-t-0 opacity-0 pointer-events-none translate-y-10'
                            : mobileSheetState === 'half'
                                ? 'h-[50vh] opacity-100 translate-y-0'
                                : 'h-[85vh] opacity-100 translate-y-0'
                        }
                    `}
                >
                    {/* Pull/Drag Handle (Mobile Portrait Only) */}
                    <div 
                        className="flex flex-col items-center py-2 shrink-0 cursor-row-resize select-none landscape:hidden border-b border-line-subtle"
                        onTouchStart={handleTouchStart}
                        onTouchEnd={handleTouchEnd}
                    >
                        <div className="w-12 h-1 rounded-full bg-line-strong mb-2" />
                        <div className="text-xs font-semibold text-ink-muted uppercase tracking-wider">
                            {tab}
                        </div>
                    </div>

                    <ControlPaneHeader
                        folderName={folderName ?? 'Photos'}
                        identityReady={identityReady}
                        identityLabel={identityLabel}
                        backgroundStatus={backgroundStatus}
                        galleryShareCount={gallerySharePersonIds.length}
                        onOpenSharing={() => setTab('sharing')}
                        onOpenShortcuts={onOpenShortcuts}
                    />

                    {/* Top Tab Headers (Landscape/Desktop Only) */}
                    <div className="hidden landscape:flex items-center border-b border-line-subtle shrink-0">
                        <SidebarTabHeader tab={tab} setTab={setTab} />
                    </div>

                {faceSearchActive && (
                    <div className="px-3 py-2 border-b border-line-subtle flex items-center gap-2">
                        <span className="text-xs text-info flex-1">Showing similar faces</span>
                        {onClearFaceSearch && (
                            <button onClick={onClearFaceSearch} className="text-xs text-ink-muted hover:text-ink">clear</button>
                        )}
                    </div>
                )}


                <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-4">
                    {tab === 'browse' && (
                        <>
                            <BrowseControls
                                mode={galleryMode}
                                query={searchQuery}
                                resultCount={searchResultCount}
                                totalCount={searchTotalCount}
                                onModeChange={onGalleryModeChange}
                                onQueryChange={onSearchChange}
                            />
                            <BrowseTab
                            tags={tags} activeTag={activeTag} onTagClick={onTagClick}
                            browseSummary={browseSummary}
                            settings={settings}
                            onUpdateAnalysis={onUpdateAnalysis}
                            thumbScale={settings.display.thumbScale}
                            onThumbScaleChange={s => onUpdateDisplay({ thumbScale: s })}
                            sortBy={settings.display.sortBy} onSortByChange={sortBy => onUpdateDisplay({ sortBy })}
                            sortOrder={settings.display.sortOrder} onSortOrderChange={sortOrder => onUpdateDisplay({ sortOrder })}
                            galleryMode={galleryMode}
                            collections={collections}
                            activeCollectionId={activeCollectionId}
                            onCollectionSelect={onCollectionSelect}
                            selectedClusterIds={selectedClusterIds}
                            onToggleSelectedCluster={onToggleSelectedCluster}
                            onRenameCollection={onRenameCollection}
                            onDeleteCollection={onDeleteCollection}
                            collectionSharePersonIds={collectionSharePersonIds}
                            clusterSharePersonIds={clusterSharePersonIds}
                            onOpenSharing={() => setTab('sharing')}
                            clusters={clusters}
                            people={people}
                            groups={groups}
                            similarFaces={similarFaces}
                            searchClusters={searchClusters}
                            activeClusterId={activeClusterId}
                            onClusterSelect={onClusterSelect}
                            getFileUrl={getFileUrl}
                            onAssociateFaceWithCluster={onAssociateFaceWithCluster}
                            onSeparatePersonGroup={onSeparatePersonGroup}
                            onOpenSimilarFace={onOpenSimilarFace}
                            onDeletePhoto={onDeletePhoto}
                            onRenameFace={onRenameFace}
                            onDeleteFace={onDeleteFace}
                            onCollectionContextMenu={onCollectionContextMenu}
                            showOnboarding={showOnboarding}
                            onDismissOnboarding={onDismissOnboarding}
                            />
                        </>
                    )}
                    {tab === 'sharing' && (
                        <LibrarySharingPanel
                            active={panelActive}
                            fotosModel={fotosModel}
                            onOpenGalleryInvitation={onOpenGalleryInvitation}
                            collections={collections}
                            onRenameCollection={onRenameCollection}
                            onDeleteCollection={onDeleteCollection}
                            clusters={allClusters}
                            galleryShareInvite={galleryShareInvite}
                            creatingGalleryShareInvite={creatingGalleryShareInvite}
                            onCreateGalleryShareInvite={onCreateGalleryShareInvite}
                            onRevokeGalleryShareInvite={onRevokeGalleryShareInvite}
                            sharePeerOptions={sharePeerOptions}
                            gallerySharePersonIds={gallerySharePersonIds}
                            collectionSharePersonIds={collectionSharePersonIds}
                            clusterSharePersonIds={clusterSharePersonIds}
                            receivedShareScopes={receivedShareScopes}
                            onGalleryShareChange={onGalleryShareChange}
                            onCollectionShareChange={onCollectionShareChange}
                            onClusterShareChange={onClusterShareChange}
                        />
                    )}
                    {tab === 'settings' && (
                        <FolderManagementPanel
                            folderName={folderName}
                            folders={folders}
                            onOpenFolder={onOpenFolder}
                            onSelectFolder={onSelectFolder}
                            onToggleFolderSelected={onToggleFolderSelected}
                            onRemoveFolder={onRemoveFolder}
                            onRescan={onRescan}
                            onReanalyze={onReanalyze}
                        />
                    )}
                    {tab === 'settings' && (
                        <SettingsTab
                            active={panelActive}
                            settings={settings} onUpdateStorage={onUpdateStorage}
                            onUpdateDisplay={onUpdateDisplay}
                            onUpdateDeviceName={onUpdateDeviceName}
                            onUpdateAnalysis={onUpdateAnalysis}
                            acceptSharing={acceptSharing}
                            onAcceptSharingChange={onAcceptSharingChange}
                            historyEnabled={historyEnabled}
                            historyReady={historyReady}
                            historyCurrentEventId={historyCurrentEventId}
                            historyBranchTree={historyBranchTree}
                            historyVisibleEntryCount={historyVisibleEntryCount}
                            historyBranchCount={historyBranchCount}
                            onHistoryEnabledChange={onHistoryEnabledChange}
                            onHistoryNavigate={onHistoryNavigate}
                            onHistoryDelete={onHistoryDelete}
                            currentFolderName={currentFolderName}
                            fotosModel={fotosModel ?? null}
                            showOnboarding={showOnboarding}
                            onDismissOnboarding={onDismissOnboarding}
                        />
                    )}
                    {tab === 'settings' && (
                        <LibraryConfigPanel
                            settings={settings}
                            onUpdateStorage={onUpdateStorage}
                            canClaimAuthorshipOnIngest={canClaimAuthorshipOnIngest}
                            claimAuthorshipOnIngest={claimAuthorshipOnIngest}
                            onClaimAuthorshipOnIngestChange={onClaimAuthorshipOnIngestChange}
                            llmComparisonPhoto={llmComparisonPhoto ?? null}
                            llmComparisonPhotoLabel={llmComparisonPhotoLabel ?? 'photo'}
                        />
                    )}
                </div>
            </aside>
        </>
    );
}

    // Desktop: fixed-width sidebar with collapse/expand
    return (
        <>
        <aside className={`
            ${tab === 'browse' ? 'w-64' : 'w-[min(34rem,48vw)]'} h-full min-h-0 overflow-hidden flex flex-col bg-panel border-l border-line-subtle shrink-0
        `}>
            <ControlPaneHeader
                folderName={folderName ?? 'Photos'}
                identityReady={identityReady}
                identityLabel={identityLabel}
                backgroundStatus={backgroundStatus}
                galleryShareCount={gallerySharePersonIds.length}
                onOpenSharing={() => setTab('sharing')}
                onOpenShortcuts={onOpenShortcuts}
                onClose={onClose}
            />

            {/* Tabs */}
            <div className="flex items-center border-b border-line-subtle">
                <SidebarTabHeader tab={tab} setTab={setTab} />
            </div>

            {/* Face search indicator */}
            {faceSearchActive && (
                <div className="px-3 py-2 border-b border-line-subtle flex items-center gap-2">
                    <span className="text-xs text-info flex-1">Showing similar faces</span>
                    {onClearFaceSearch && (
                        <button onClick={onClearFaceSearch} className="text-xs text-ink-muted hover:text-ink">clear</button>
                    )}
                </div>
            )}


            {/* Content */}
            <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-4">
                {tab === 'browse' && (
                    <>
                        <BrowseControls
                            mode={galleryMode}
                            query={searchQuery}
                            resultCount={searchResultCount}
                            totalCount={searchTotalCount}
                            onModeChange={onGalleryModeChange}
                            onQueryChange={onSearchChange}
                        />
                        <BrowseTab
                        tags={tags}
                        activeTag={activeTag}
                        onTagClick={onTagClick}
                        browseSummary={browseSummary}
                        settings={settings}
                        onUpdateAnalysis={onUpdateAnalysis}
                        thumbScale={settings.display.thumbScale}
                        onThumbScaleChange={s => onUpdateDisplay({ thumbScale: s })}
                        sortBy={settings.display.sortBy}
                        onSortByChange={sortBy => onUpdateDisplay({ sortBy })}
                        sortOrder={settings.display.sortOrder}
                        onSortOrderChange={sortOrder => onUpdateDisplay({ sortOrder })}
                        galleryMode={galleryMode}
                        collections={collections}
                        activeCollectionId={activeCollectionId}
                        onCollectionSelect={onCollectionSelect}
                        selectedClusterIds={selectedClusterIds}
                        onToggleSelectedCluster={onToggleSelectedCluster}
                        onRenameCollection={onRenameCollection}
                        onDeleteCollection={onDeleteCollection}
                        collectionSharePersonIds={collectionSharePersonIds}
                        clusterSharePersonIds={clusterSharePersonIds}
                        onOpenSharing={() => setTab('sharing')}
                        clusters={clusters}
                        people={people}
                        groups={groups}
                        similarFaces={similarFaces}
                        searchClusters={searchClusters}
                        activeClusterId={activeClusterId}
                        onClusterSelect={onClusterSelect}
                        getFileUrl={getFileUrl}
                        onAssociateFaceWithCluster={onAssociateFaceWithCluster}
                        onSeparatePersonGroup={onSeparatePersonGroup}
                        onOpenSimilarFace={onOpenSimilarFace}
                        onDeletePhoto={onDeletePhoto}
                        onRenameFace={onRenameFace}
                        onDeleteFace={onDeleteFace}
                        onCollectionContextMenu={onCollectionContextMenu}
                        showOnboarding={showOnboarding}
                        onDismissOnboarding={onDismissOnboarding}
                        />
                    </>
                )}
                {tab === 'sharing' && (
                    <LibrarySharingPanel
                        active={panelActive}
                        fotosModel={fotosModel}
                        onOpenGalleryInvitation={onOpenGalleryInvitation}
                        collections={collections}
                        onRenameCollection={onRenameCollection}
                        onDeleteCollection={onDeleteCollection}
                        clusters={allClusters}
                        galleryShareInvite={galleryShareInvite}
                        creatingGalleryShareInvite={creatingGalleryShareInvite}
                        onCreateGalleryShareInvite={onCreateGalleryShareInvite}
                        onRevokeGalleryShareInvite={onRevokeGalleryShareInvite}
                        sharePeerOptions={sharePeerOptions}
                        gallerySharePersonIds={gallerySharePersonIds}
                        collectionSharePersonIds={collectionSharePersonIds}
                        clusterSharePersonIds={clusterSharePersonIds}
                        receivedShareScopes={receivedShareScopes}
                        onGalleryShareChange={onGalleryShareChange}
                        onCollectionShareChange={onCollectionShareChange}
                        onClusterShareChange={onClusterShareChange}
                    />
                )}
                {tab === 'settings' && (
                    <FolderManagementPanel
                        folderName={folderName}
                        folders={folders}
                        onOpenFolder={onOpenFolder}
                        onSelectFolder={onSelectFolder}
                        onToggleFolderSelected={onToggleFolderSelected}
                        onRemoveFolder={onRemoveFolder}
                        onRescan={onRescan}
                        onReanalyze={onReanalyze}
                    />
                )}
                {tab === 'settings' && (
                    <SettingsTab
                        active={panelActive}
                        settings={settings}
                        onUpdateStorage={onUpdateStorage}
                        onUpdateDisplay={onUpdateDisplay}
                        onUpdateDeviceName={onUpdateDeviceName}
                        onUpdateAnalysis={onUpdateAnalysis}
                        acceptSharing={acceptSharing}
                        onAcceptSharingChange={onAcceptSharingChange}
                        historyEnabled={historyEnabled}
                        historyReady={historyReady}
                        historyCurrentEventId={historyCurrentEventId}
                        historyBranchTree={historyBranchTree}
                        historyVisibleEntryCount={historyVisibleEntryCount}
                        historyBranchCount={historyBranchCount}
                        onHistoryEnabledChange={onHistoryEnabledChange}
                        onHistoryNavigate={onHistoryNavigate}
                        onHistoryDelete={onHistoryDelete}
                        currentFolderName={currentFolderName}
                        fotosModel={fotosModel ?? null}
                        showOnboarding={showOnboarding}
                        onDismissOnboarding={onDismissOnboarding}
                    />
                )}
                {tab === 'settings' && (
                    <LibraryConfigPanel
                        settings={settings}
                        onUpdateStorage={onUpdateStorage}
                        canClaimAuthorshipOnIngest={canClaimAuthorshipOnIngest}
                        claimAuthorshipOnIngest={claimAuthorshipOnIngest}
                        onClaimAuthorshipOnIngestChange={onClaimAuthorshipOnIngestChange}
                        llmComparisonPhoto={llmComparisonPhoto ?? null}
                        llmComparisonPhotoLabel={llmComparisonPhotoLabel ?? 'photo'}
                    />
                )}
            </div>
        </aside>

        </>
    );
}

function SidebarTabHeader({ tab, setTab }: { tab: SidebarTab; setTab: (tab: SidebarTab) => void }) {
    return (
        <div className="grid min-h-11 flex-1 grid-cols-3 gap-1 p-1.5" aria-label="Side panel">
            {(['browse', 'sharing', 'settings'] as const).map(value => (
                <button key={value} type="button" onClick={() => setTab(value)} aria-pressed={tab === value} className={`min-h-9 rounded-md px-2 text-[12px] capitalize ${tab === value ? 'bg-card text-ink shadow-sm' : 'text-ink-muted hover:bg-hover hover:text-ink'}`}>
                    {value}
                </button>
            ))}
        </div>
    );
}

function TabBtnIcon({
    active,
    onClick,
    label,
    icon,
}: {
    active: boolean;
    onClick: () => void;
    label: string;
    icon: 'browse' | 'sharing' | 'settings';
}) {
    const Icon = icon === 'browse' ? Compass : icon === 'sharing' ? Link : Settings;
    return (
        <button
            type="button"
            onClick={onClick}
            className={`flex flex-col items-center justify-center flex-1 h-full py-1 text-xs font-semibold transition-colors ${
                active ? 'text-accent' : 'text-ink-muted hover:text-ink'
            }`}
        >
            <Icon className="w-5 h-5 mb-0.5" />
            <span>{label}</span>
        </button>
    );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
    return <div className="text-xs text-ink-muted uppercase tracking-wider font-medium">{children}</div>;
}

function CollapsibleSection({
    label,
    defaultOpen = true,
    actions,
    children,
}: {
    label: string;
    defaultOpen?: boolean;
    actions?: React.ReactNode;
    children: React.ReactNode;
}) {
    const [open, setOpen] = useState(defaultOpen);
    return (
        <div>
            <div className="flex items-center justify-between gap-2">
                <button
                    onClick={() => setOpen(o => !o)}
                    className="flex min-w-0 flex-1 items-center gap-1 text-xs text-ink-muted uppercase tracking-wider font-medium hover:text-ink transition-colors"
                >
                    <ChevronDown className={`w-3 h-3 transition-transform ${open ? '' : '-rotate-90'}`} />
                    {label}
                </button>
                {actions ? <div className="flex shrink-0 items-center">{actions}</div> : null}
            </div>
            {open && <div className="mt-1.5 space-y-2">{children}</div>}
        </div>
    );
}

function SizeSlider({ value, onChange }: { value: number; onChange: (value: number) => void }) {
    // Track the value locally while dragging so the slider and label stay smooth,
    // and only commit to settings on release. Committing on every tick triggers a
    // synchronous localStorage write plus an async settings persist, which re-renders
    // the gallery mid-drag and makes the thumbnails flicker.
    const [draft, setDraft] = useState(value);
    const dragging = useRef(false);

    useEffect(() => {
        if (!dragging.current) {
            setDraft(value);
        }
    }, [value]);

    const commit = useCallback((next: number) => {
        dragging.current = false;
        if (next !== value) {
            onChange(next);
        }
    }, [onChange, value]);

    return (
        <div className="flex items-center gap-2 mt-1.5">
            <SlidersHorizontal className="w-3 h-3 text-ink-muted shrink-0" />
            <input
                type="range"
                min={60}
                max={400}
                step={10}
                value={draft}
                onChange={e => { dragging.current = true; setDraft(parseInt(e.target.value)); }}
                onPointerUp={e => commit(parseInt((e.target as HTMLInputElement).value))}
                onKeyUp={e => commit(parseInt((e.target as HTMLInputElement).value))}
                onBlur={e => commit(parseInt(e.target.value))}
                className="flex-1 accent-accent h-1"
            />
            <span className="text-xs text-ink-muted w-8 text-right tabular-nums">{draft}</span>
        </div>
    );
}

function BrowseTab({
    tags, activeTag, onTagClick,
    browseSummary,
    settings, onUpdateAnalysis,
    thumbScale, onThumbScaleChange,
    sortBy, onSortByChange,
    sortOrder, onSortOrderChange,
    galleryMode,
    collections, activeCollectionId, onCollectionSelect,
    selectedClusterIds, onToggleSelectedCluster, onRenameCollection, onDeleteCollection,
    collectionSharePersonIds, clusterSharePersonIds, onOpenSharing,
    clusters, people, groups,
    similarFaces, searchClusters,
    activeClusterId, onClusterSelect,
    getFileUrl,
    onAssociateFaceWithCluster,
    onSeparatePersonGroup,
    onOpenSimilarFace, onDeletePhoto,
    onRenameFace, onDeleteFace,
    onCollectionContextMenu,
    showOnboarding,
    onDismissOnboarding,
}: {
    tags: [string, number][];
    activeTag: string | null;
    onTagClick: (tag: string | null) => void;
    browseSummary: string;
    settings: FotosSettings;
    onUpdateAnalysis: (updates: Partial<FotosSettings['analysis']>) => void;
    thumbScale: number;
    onThumbScaleChange: (s: number) => void;
    sortBy: string;
    onSortByChange: (s: 'date' | 'name' | 'added') => void;
    sortOrder: string;
    onSortOrderChange: (o: 'asc' | 'desc') => void;
    galleryMode: 'images' | 'clusters';
    collections: FotosCollectionSummary[];
    activeCollectionId: string | null;
    onCollectionSelect: (collectionId: string | null) => void;
    selectedClusterIds: string[];
    onToggleSelectedCluster: (clusterId: string) => void;
    onRenameCollection: (collectionId: string, name: string) => void;
    onDeleteCollection: (collectionId: string) => void;
    collectionSharePersonIds: Record<string, string[]>;
    clusterSharePersonIds: Record<string, string[]>;
    onOpenSharing: () => void;
    clusters: FaceClusterSummary[];
    people: FaceClusterSummary[];
    groups: FaceClusterSummary[];
    similarFaces: SimilarFaceMatch[];
    searchClusters: FaceClusterSummary[];
    activeClusterId: string | null;
    onClusterSelect: (clusterId: string | null) => void;
    getFileUrl: (relativePath: string) => Promise<string>;
    onAssociateFaceWithCluster: (photoHash: string, faceIndex: number, clusterId: string) => void;
    onSeparatePersonGroup: (personId: string) => void;
    onOpenSimilarFace: (match: SimilarFaceMatch) => void;
    onDeletePhoto: (hash: string) => void;
    onRenameFace: (clusterId: string, name: string) => Promise<void> | void;
    onDeleteFace: (clusterId: string) => void;
    onCollectionContextMenu?: (collection: FotosCollectionSummary, event: React.MouseEvent | React.TouchEvent) => void;
    showOnboarding?: boolean;
    onDismissOnboarding?: () => void;
}) {
    const activeCluster = clusters.find(cluster => cluster.clusterId === activeClusterId) ?? null;
    const selectedAssociationClusterId = activeCluster
        && activeCluster.clusterId !== 'current-match'
        && activeCluster.memberClusterIds.length === 1
        ? activeCluster.memberClusterIds[0]
        : null;
    const activePersonGroupId = activeCluster?.personId && activeCluster.memberClusterIds.length > 1
        ? activeCluster.personId
        : null;
    const selectedClusterIdSet = new Set(selectedClusterIds);

    return (
        <>
            {showOnboarding && (
                <div className="relative bg-accent text-ink-on-accent p-3 rounded-lg shadow-float mb-3 animate-[viewFadeIn_300ms_ease] z-50">
                    <div className="flex items-start justify-between gap-2">
                        <div>
                            <p className="font-semibold text-xs mb-0.5">📂 Sidebar Navigation</p>
                            <p className="text-xs opacity-90 leading-tight">Switch between Browse and Settings sections here.</p>
                        </div>
                        <button type="button" onClick={onDismissOnboarding} className="opacity-70 hover:opacity-100 text-xs font-bold shrink-0">✕</button>
                    </div>
                </div>
            )}

            {/* Stats */}
            <div className="text-xs text-ink-muted">
                {browseSummary}
            </div>

            <CollapsibleSection
                label="Collections"
                defaultOpen={collections.length > 0}
            >
                {collections.length === 0 ? (
                    <div className="rounded-md border border-dashed border-line-subtle px-2.5 py-2 text-xs text-ink-muted">
                        Select photos or people, then use the selection action bar to create a collection.
                    </div>
                ) : (
                    <div className="space-y-1.5">
                        {collections.map(collection => (
                            <CollectionRow
                                key={collection.id}
                                collection={collection}
                                active={collection.id === activeCollectionId}
                                onClick={() => onCollectionSelect(collection.id === activeCollectionId ? null : collection.id)}
                                onRename={onRenameCollection}
                                onDelete={onDeleteCollection}
                                sharedCount={collectionSharePersonIds[collection.id]?.length ?? 0}
                                onOpenSharing={onOpenSharing}
                                onContextMenu={(e) => onCollectionContextMenu?.(collection, e)}
                            />
                        ))}
                    </div>
                )}
            </CollapsibleSection>

            {galleryMode === 'clusters' && (
                <>
                    <div>
                        <SectionLabel>Sensitivity</SectionLabel>
                        <div className={`mt-1.5 space-y-1.5 ${settings.analysis.faceAnalyticsEnabled ? '' : 'opacity-45'}`}>
                            <div className="flex items-center gap-2">
                                <input
                                    type="range"
                                    min={0}
                                    max={100}
                                    step={1}
                                    value={settings.analysis.clusterSensitivity}
                                    onChange={e => onUpdateAnalysis({ clusterSensitivity: parseInt(e.target.value, 10) || 0 })}
                                    disabled={!settings.analysis.faceAnalyticsEnabled}
                                    className="flex-1 accent-accent h-1"
                                />
                                <span className="w-8 text-right text-xs text-ink-muted tabular-nums">
                                    {settings.analysis.clusterSensitivity}
                                </span>
                            </div>
                            <div className="flex items-center justify-between text-xs text-ink-muted">
                                <span>Merge more</span>
                                <span>Split more</span>
                            </div>
                            <div className="text-xs text-ink-muted">
                                {clusters.length} clusters at this setting
                            </div>
                        </div>
                    </div>

                    {activeClusterId && (
                        <button
                            onClick={() => onClusterSelect(null)}
                            className="w-full text-left text-xs text-ink-muted hover:text-ink"
                        >
                            ← Back to all clusters
                        </button>
                    )}

                    {activePersonGroupId && (
                        <div className="rounded-md border border-line-subtle bg-subtle px-2.5 py-2">
                            <div className="text-xs text-ink-muted">
                                This person is an explicit collapse of {activeCluster?.memberClusterIds.length ?? 0} clusters.
                            </div>
                            <button
                                onClick={() => onSeparatePersonGroup(activePersonGroupId)}
                                className="mt-2 rounded-md border border-line-subtle bg-field px-2 py-1 text-xs uppercase tracking-[0.16em] text-ink-muted transition-colors hover:bg-hover hover:text-ink"
                            >
                                Separate Clusters
                            </button>
                        </div>
                    )}

                    {people.length > 0 && (
                        <div>
                            <SectionLabel>People</SectionLabel>
                            <div className="mt-1.5 space-y-1">
                                {people.map(cluster => (
                                    <ClusterBrowseRow
                                        key={cluster.clusterId}
                                        cluster={cluster}
                                        active={cluster.clusterId === activeClusterId}
                                        onClick={() => onClusterSelect(cluster.clusterId)}
                                        getFileUrl={getFileUrl}
                                        showSelectionCheckbox
                                        selectionActive={selectedClusterIdSet.size > 0}
                                        selectionChecked={selectedClusterIdSet.has(cluster.clusterId)}
                                        onToggleSelection={() => onToggleSelectedCluster(cluster.clusterId)}
                                        onRename={onRenameFace}
                                        onDelete={cluster.memberClusterIds.length === 1 ? onDeleteFace : undefined}
                                        sharedCount={clusterSharePersonIds[cluster.clusterId]?.length ?? 0}
                                        onOpenSharing={onOpenSharing}
                                    />
                                ))}
                            </div>
                        </div>
                    )}

                    {groups.length > 0 && (
                        <div>
                            <SectionLabel>Groups</SectionLabel>
                            <div className="mt-1.5 space-y-1">
                                {groups.map(cluster => (
                                    <ClusterBrowseRow
                                        key={cluster.clusterId}
                                        cluster={cluster}
                                        active={cluster.clusterId === activeClusterId}
                                        onClick={() => onClusterSelect(cluster.clusterId)}
                                        getFileUrl={getFileUrl}
                                        showSelectionCheckbox
                                        selectionActive={selectedClusterIdSet.size > 0}
                                        selectionChecked={selectedClusterIdSet.has(cluster.clusterId)}
                                        onToggleSelection={() => onToggleSelectedCluster(cluster.clusterId)}
                                        onRename={onRenameFace}
                                        onDelete={cluster.memberClusterIds.length === 1 ? onDeleteFace : undefined}
                                        sharedCount={clusterSharePersonIds[cluster.clusterId]?.length ?? 0}
                                        onOpenSharing={onOpenSharing}
                                    />
                                ))}
                            </div>
                        </div>
                    )}
                </>
            )}

            {similarFaces.length > 0 && (
                <>
                    {searchClusters.length > 0 && (
                        <div>
                            <SectionLabel>Clusters</SectionLabel>
                            <div className="mt-1.5 space-y-1">
                                {searchClusters.map(cluster => (
                                    <ClusterBrowseRow
                                        key={cluster.clusterId}
                                        cluster={cluster}
                                        active={cluster.clusterId === activeClusterId}
                                        onClick={() => onClusterSelect(cluster.clusterId)}
                                        getFileUrl={getFileUrl}
                                        showSelectionCheckbox
                                        selectionActive={selectedClusterIdSet.size > 0}
                                        selectionChecked={selectedClusterIdSet.has(cluster.clusterId)}
                                        onToggleSelection={() => onToggleSelectedCluster(cluster.clusterId)}
                                        onRename={onRenameFace}
                                        onDelete={cluster.memberClusterIds.length === 1 ? onDeleteFace : undefined}
                                        sharedCount={clusterSharePersonIds[cluster.clusterId]?.length ?? 0}
                                        onOpenSharing={onOpenSharing}
                                    />
                                ))}
                            </div>
                        </div>
                    )}

                    <div>
                            <SectionLabel>Similar Faces</SectionLabel>
                            {selectedAssociationClusterId ? (
                                <div className="mt-1 text-xs text-ink-muted">
                                    Check faces to add them to the selected cluster.
                                </div>
                            ) : null}
                        <div className="mt-1.5 space-y-1">
                            {similarFaces.slice(0, 12).map(match => {
                                const avatarKey = `${match.photo.hash}:${match.faceIndex}`;
                                return (
                                    <SimilarFaceRow
                                        key={avatarKey}
                                        match={match}
                                        getFileUrl={getFileUrl}
                                        canAssociate={selectedAssociationClusterId !== null}
                                        associated={selectedAssociationClusterId !== null && match.clusterId === selectedAssociationClusterId}
                                        onAssociate={selectedAssociationClusterId
                                            ? () => onAssociateFaceWithCluster(match.photo.hash, match.faceIndex, selectedAssociationClusterId)
                                            : undefined}
                                        onOpen={() => onOpenSimilarFace(match)}
                                        onRename={match.clusterId ? name => onRenameFace(match.clusterId!, name) : undefined}
                                        onDelete={() => onDeletePhoto(match.photo.hash)}
                                    />
                                );
                            })}
                        </div>
                    </div>
                </>
            )}

            {galleryMode === 'images' && (
                <>
                    {/* Size slider */}
                    <div>
                        <SectionLabel>Size</SectionLabel>
                        <SizeSlider value={thumbScale} onChange={onThumbScaleChange} />
                    </div>

                    {/* Sort */}
                    <div>
                        <SectionLabel>Sort</SectionLabel>
                        <div className="flex items-center gap-1.5 mt-1.5">
                            <select
                                value={sortBy}
                                onChange={e => onSortByChange(e.target.value as 'date' | 'name' | 'added')}
                                className="flex-1 bg-subtle border border-line-subtle text-xs text-ink-secondary px-2 py-1 rounded-md focus:outline-none cursor-pointer"
                            >
                                <option value="date">Date</option>
                                <option value="name">Name</option>
                                <option value="added">Added</option>
                            </select>
                            <button
                                onClick={() => onSortOrderChange(sortOrder === 'asc' ? 'desc' : 'asc')}
                                className="text-xs text-ink-muted hover:text-ink px-2 py-1 bg-subtle rounded-md border border-line-subtle"
                            >
                                {sortOrder === 'desc' ? 'Newest' : 'Oldest'}
                            </button>
                        </div>
                    </div>

                    {/* Tags */}
                    {tags.length > 0 && (
                        <div>
                            <SectionLabel>Tags</SectionLabel>
                            <div className="flex flex-wrap gap-1 mt-1.5">
                                <TagPill active={!activeTag} onClick={() => onTagClick(null)} label="All" />
                                {tags.map(([tag, count]) => (
                                    <TagPill
                                        key={tag}
                                        active={activeTag === tag}
                                        onClick={() => onTagClick(activeTag === tag ? null : tag)}
                                        label={`${tag} ${count}`}
                                    />
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Detected faces */}
                    {clusters.length > 0 && (
                        <CollapsibleSection label="Faces" defaultOpen={false}>
                            <div className="space-y-1">
                                {clusters.map(cluster => (
                                    <ClusterBrowseRow
                                        key={cluster.clusterId}
                                        cluster={cluster}
                                        active={false}
                                        onClick={() => {
                                            onClusterSelect(cluster.clusterId);
                                        }}
                                        getFileUrl={getFileUrl}
                                        showSelectionCheckbox
                                        selectionActive={selectedClusterIdSet.size > 0}
                                        selectionChecked={selectedClusterIdSet.has(cluster.clusterId)}
                                        onToggleSelection={() => onToggleSelectedCluster(cluster.clusterId)}
                                        onRename={onRenameFace}
                                        onDelete={cluster.memberClusterIds.length === 1 ? onDeleteFace : undefined}
                                        sharedCount={clusterSharePersonIds[cluster.clusterId]?.length ?? 0}
                                        onOpenSharing={onOpenSharing}
                                    />
                                ))}
                            </div>
                        </CollapsibleSection>
                    )}
                </>
            )}
        </>
    );
}

function TagPill({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
    return (
        <button
            onClick={onClick}
            className={`px-2 py-0.5 rounded-full text-xs border transition-colors ${
                active
                    ? 'bg-hover text-ink border-line-strong'
                    : 'bg-subtle text-ink-muted border-transparent hover:text-ink'
            }`}
        >
            {label}
        </button>
    );
}

function CollectionRow({
    collection,
    active,
    onClick,
    onRename,
    onDelete,
    sharedCount,
    onOpenSharing,
    onContextMenu,
}: {
    collection: FotosCollectionSummary;
    active: boolean;
    onClick: () => void;
    onRename: (collectionId: string, name: string) => void;
    onDelete: (collectionId: string) => void;
    sharedCount: number;
    onOpenSharing: () => void;
    onContextMenu?: (e: React.MouseEvent | React.TouchEvent) => void;
}) {
    const timerRef = useRef<NodeJS.Timeout | null>(null);
    const hasLongPressed = useRef(false);

    const handleTouchStart = useCallback((e: React.TouchEvent) => {
        hasLongPressed.current = false;
        timerRef.current = setTimeout(() => {
            hasLongPressed.current = true;
            if (onContextMenu) {
                onContextMenu(e);
            }
        }, 600);
    }, [onContextMenu]);

    const handleTouchMove = useCallback(() => {
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
    }, []);

    const handleTouchEnd = useCallback((e: React.TouchEvent) => {
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        if (hasLongPressed.current) {
            e.preventDefault();
            e.stopPropagation();
        }
    }, []);

    return (
        <div
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (onContextMenu) {
                    onContextMenu(e);
                }
            }}
            className={`group flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left transition-colors ${
                active
                    ? 'border-accent bg-accent-soft'
                    : 'border-line-subtle bg-subtle hover:bg-hover'
            }`}
        >
            <button
                type="button"
                onClick={onClick}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-line-subtle bg-field text-xs font-semibold text-ink-muted transition-colors hover:bg-hover hover:text-ink"
                aria-label={`Open collection ${collection.name}`}
            >
                {collection.photoCount}
            </button>
            <div className="min-w-0 flex-1">
                <InlineRenameField
                    value={collection.name}
                    fallback={collection.name}
                    placeholder="Name this collection"
                    onSubmit={name => onRename(collection.id, name)}
                />
                <div className="text-xs text-ink-muted">
                    {collection.photoCount} photo{collection.photoCount === 1 ? '' : 's'} · {collection.faceCount} face{collection.faceCount === 1 ? '' : 's'}
                </div>
            </div>
            {sharedCount > 0 ? (
                <button type="button" onClick={onOpenSharing} className="flex min-h-11 items-center gap-1.5 rounded-md px-2 text-xs text-success hover:bg-success-soft" aria-label={`${collection.name} shared with ${sharedCount} ${sharedCount === 1 ? 'person' : 'people'}`} title="Open sharing">
                    <Link className="h-3.5 w-3.5" /> {sharedCount}
                </button>
            ) : null}
            <button
                type="button"
                onClick={event => {
                    event.stopPropagation();
                    onDelete(collection.id);
                }}
                onKeyDown={event => event.stopPropagation()}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-danger-soft hover:text-danger"
                aria-label={`Delete collection ${collection.name}`}
                title="Delete collection"
            >
                <Trash2 className="h-3 w-3" />
            </button>
        </div>
    );
}

function ClusterBrowseRow({
    cluster,
    active,
    onClick,
    getFileUrl,
    showSelectionCheckbox,
    selectionActive,
    selectionChecked,
    onToggleSelection,
    onRename,
    onDelete,
    sharedCount = 0,
    onOpenSharing,
}: {
    cluster: FaceClusterSummary;
    active: boolean;
    onClick: () => void;
    getFileUrl: (relativePath: string) => Promise<string>;
    showSelectionCheckbox?: boolean;
    selectionActive?: boolean;
    selectionChecked?: boolean;
    onToggleSelection?: () => void;
    onRename?: (clusterId: string, name: string) => Promise<void> | void;
    onDelete?: (clusterId: string) => void;
    sharedCount?: number;
    onOpenSharing?: () => void;
}) {
    const [avatarUrl, setAvatarUrl] = useState<string | null>(null);

    useEffect(() => {
        if (!cluster.avatarPath) {
            setAvatarUrl(null);
            return;
        }

        let cancelled = false;
        void getFileUrl(cluster.avatarPath)
            .then(url => {
                if (!cancelled) {
                    setAvatarUrl(url);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setAvatarUrl(null);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [cluster.avatarPath, getFileUrl]);

    return (
        <div
            className={`group flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left transition-colors ${
                selectionChecked
                    ? 'border-selected bg-sky-950/55 ring-1 ring-selected/70'
                    : active
                    ? 'border-accent bg-accent-soft'
                    : 'border-line-subtle bg-subtle hover:bg-hover'
            }`}
        >
            <button
                type="button"
                onClick={selectionActive ? onToggleSelection : onClick}
                onKeyDown={event => {
                    if (event.key.toLowerCase() === 'x') {
                        event.preventDefault();
                        onToggleSelection?.();
                    }
                }}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-opacity hover:opacity-80"
                aria-label={`Open ${cluster.label}`}
            >
                {avatarUrl ? (
                    <img src={avatarUrl} alt="" className="h-9 w-9 rounded-full object-cover border border-line-subtle" />
                ) : (
                    <span className="h-9 w-9 rounded-full bg-hover border border-line-subtle" />
                )}
            </button>
            <div className="min-w-0 flex-1">
                {onRename ? (
                    <InlineRenameField
                        value={cluster.personName}
                        fallback={cluster.label}
                        placeholder={cluster.memberClusterIds.length > 1 ? 'Name this person' : 'Name this cluster'}
                        onSubmit={name => onRename(cluster.memberClusterIds[0] ?? cluster.clusterId, name)}
                    />
                ) : (
                    <div className="truncate text-xs text-ink">{cluster.label}</div>
                )}
                <div className="text-xs text-ink-muted">
                    {cluster.faceCount} faces · {cluster.photoCount} photos
                    {cluster.memberClusterIds.length > 1 ? ` · ${cluster.memberClusterIds.length} clusters` : ''}
                </div>
            </div>
            {sharedCount > 0 && onOpenSharing ? (
                <button type="button" onClick={onOpenSharing} className="flex min-h-11 items-center gap-1.5 rounded-md px-2 text-xs text-success hover:bg-success-soft" aria-label={`${cluster.label} shared with ${sharedCount} ${sharedCount === 1 ? 'person' : 'people'}`} title="Open sharing">
                    <Link className="h-3.5 w-3.5" /> {sharedCount}
                </button>
            ) : null}
            {(showSelectionCheckbox || onDelete) && (
                <div className="flex shrink-0 items-center gap-1.5">
                    {onDelete && (
                        <button
                            type="button"
                            onClick={event => {
                                event.stopPropagation();
                                onDelete(cluster.memberClusterIds[0] ?? cluster.clusterId);
                            }}
                            onKeyDown={event => event.stopPropagation()}
                            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-danger-soft hover:text-danger"
                            aria-label={`Delete face cluster ${cluster.label}`}
                            title="Delete cluster"
                        >
                            <Trash2 className="h-3 w-3" />
                        </button>
                    )}
                    {showSelectionCheckbox ? (
                        <label
                            className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-hover"
                            title={selectionChecked ? 'Remove from collection selection' : 'Add to collection selection'}
                        >
                            <input
                                type="checkbox"
                                checked={Boolean(selectionChecked)}
                                onChange={() => onToggleSelection?.()}
                                className="h-5 w-5 rounded-sm border border-line-strong bg-field accent-selected"
                                aria-label={selectionChecked ? `Remove ${cluster.label} from collection selection` : `Add ${cluster.label} to collection selection`}
                            />
                        </label>
                    ) : null}
                </div>
            )}
        </div>
    );
}

function SimilarFaceRow({
    match,
    getFileUrl,
    canAssociate,
    associated,
    onAssociate,
    onOpen,
    onRename,
    onDelete,
}: {
    match: SimilarFaceMatch;
    getFileUrl: (relativePath: string) => Promise<string>;
    canAssociate: boolean;
    associated: boolean;
    onAssociate?: () => void;
    onOpen: () => void;
    onRename?: (name: string) => Promise<void> | void;
    onDelete: () => void;
}) {
    const [src, setSrc] = useState<string | null>(null);

    useEffect(() => {
        if (!match.cropPath) {
            setSrc(null);
            return;
        }

        let cancelled = false;
        void getFileUrl(match.cropPath)
            .then(url => {
                if (!cancelled) {
                    setSrc(url);
                }
            })
            .catch(() => {
                if (!cancelled) {
                    setSrc(null);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [match.cropPath, getFileUrl]);

    return (
        <div
            className="group flex items-center gap-2 rounded-md border border-line-subtle bg-subtle px-2 py-1.5 text-left transition-colors hover:bg-hover"
        >
            <button
                type="button"
                onClick={onOpen}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-opacity hover:opacity-80"
                aria-label={`Open ${match.photo.name}`}
            >
                {src ? (
                    <img src={src} alt="" className="h-9 w-9 rounded-full object-cover border border-line-subtle" />
                ) : (
                    <span className="h-9 w-9 rounded-full bg-hover border border-line-subtle" />
                )}
            </button>
            <div className="min-w-0 flex-1" title={`Open ${match.photo.name}`}>
                <div className="truncate text-xs text-ink">{match.photo.name}</div>
                <div className="text-xs text-ink-muted">{(match.similarity * 100).toFixed(0)}% match</div>
                {match.clusterId && onRename ? (
                    <div className="mt-1">
                        <InlineRenameField
                            value={match.personName}
                            fallback={match.personName?.trim() || 'Unknown'}
                            onSubmit={onRename}
                            labelClassName="truncate text-xs text-ink-muted"
                            inputClassName="min-w-0 flex-1 rounded-md border border-accent-border bg-field px-2 py-1 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
                        />
                    </div>
                ) : (
                    <div className="text-xs text-ink-muted">{match.personName?.trim() || 'Unknown'}</div>
                )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
                <button
                    type="button"
                    onClick={onDelete}
                    className="flex h-11 w-11 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-danger-soft hover:text-danger"
                    aria-label={`Delete ${match.photo.name}`}
                    title={`Delete ${match.photo.name}`}
                >
                    <Trash2 className="h-3.5 w-3.5" />
                </button>
                <button
                    type="button"
                    disabled={!canAssociate || associated}
                    onClick={onAssociate}
                    className={`flex h-11 w-11 items-center justify-center rounded-md border transition-colors ${
                        associated
                            ? 'border-accent bg-accent text-ink-on-accent'
                            : canAssociate
                                ? 'border-line-strong bg-field text-ink-muted hover:border-accent hover:bg-accent-soft hover:text-accent'
                                : 'border-line-subtle bg-subtle text-transparent opacity-45 cursor-not-allowed'
                    }`}
                    title={
                        associated
                            ? 'Already associated with the selected cluster'
                            : canAssociate
                                ? 'Associate with the selected cluster'
                                : 'Select a cluster first'
                    }
                    aria-label={
                        associated
                            ? `${match.photo.name} is associated with the selected cluster`
                            : canAssociate
                                ? `Associate ${match.photo.name} with the selected cluster`
                                : 'Select a cluster before associating this face'
                    }
                >
                    <Check className="h-3 w-3" />
                </button>
            </div>
        </div>
    );
}

function FolderManagementPanel({
    folderName,
    folders,
    onOpenFolder,
    onSelectFolder,
    onToggleFolderSelected,
    onRemoveFolder,
    onRescan,
    onReanalyze,
}: {
    folderName?: string | null;
    folders?: ManagedFolder[];
    onOpenFolder?: () => void;
    onSelectFolder?: (folderId: string) => void;
    onToggleFolderSelected?: (folderId: string) => void;
    onRemoveFolder?: (folderId: string) => void;
    onRescan?: () => void;
    onReanalyze?: () => void;
}) {
    const managedFolders = folders ?? [];
    if (managedFolders.length === 0 && !folderName && !onOpenFolder && !onRescan && !onReanalyze) return null;

    return (
        <>
            <SectionLabel>Library</SectionLabel>
            <CollapsibleSection
                label="Folders"
                actions={onOpenFolder ? (
                    <button type="button" onClick={onOpenFolder} className="flex h-11 w-11 items-center justify-center rounded-md border border-line-subtle bg-subtle text-lg text-ink-muted hover:bg-hover hover:text-ink" aria-label="Add photo folder" title="Add photo folder">+</button>
                ) : undefined}
            >
                <div className="space-y-2">
                    {managedFolders.length > 0 ? (
                        <div className="space-y-1">
                            {managedFolders.map(folder => {
                                const selected = folder.selected !== false;
                                return (
                                    <div key={folder.id} className={`flex min-h-11 items-center gap-1.5 rounded-md border px-2 text-xs transition-opacity ${folder.isCurrent ? 'border-line bg-subtle text-ink' : 'border-line-subtle bg-subtle text-ink-muted'} ${selected ? '' : 'opacity-60'}`}>
                                        {onToggleFolderSelected ? (
                                            <button
                                                type="button"
                                                role="checkbox"
                                                aria-checked={selected}
                                                onClick={() => onToggleFolderSelected(folder.id)}
                                                className="flex h-11 w-9 shrink-0 items-center justify-center rounded-md text-ink-muted hover:text-ink"
                                                aria-label={selected ? `Hide ${folder.name} from gallery` : `Show ${folder.name} in gallery`}
                                                title={selected ? `Hide ${folder.name} from gallery` : `Show ${folder.name} in gallery`}
                                            >
                                                <span className={`flex h-4 w-4 items-center justify-center rounded border transition-colors ${selected ? 'border-accent bg-accent text-ink-on-accent' : 'border-line-strong bg-field text-transparent'}`}>
                                                    <Check className="h-3 w-3" />
                                                </span>
                                            </button>
                                        ) : null}
                                        <button type="button" onClick={() => onSelectFolder?.(folder.id)} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left" title={folder.name} aria-current={folder.isCurrent ? 'true' : undefined}>
                                            <FolderOpen className="h-4 w-4 shrink-0 text-ink-muted" />
                                            <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                                        </button>
                                        {folder.ingesting ? <span className="uppercase tracking-wider text-accent">indexing</span> : null}
                                        {folder.entryCount > 0 ? <span className="tabular-nums text-ink-muted">{folder.entryCount}</span> : null}
                                        {folder.isCurrent ? <span className="uppercase tracking-wider text-ink-muted">current</span> : null}
                                        {onRemoveFolder ? (
                                            <button type="button" onClick={() => onRemoveFolder(folder.id)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-danger-soft hover:text-danger" aria-label={`Remove ${folder.name}`} title={`Remove ${folder.name}`}><Trash2 className="h-4 w-4" /></button>
                                        ) : null}
                                    </div>
                                );
                            })}
                        </div>
                    ) : folderName ? (
                        <div className="flex min-h-11 items-center gap-2 rounded-md border border-line-subtle bg-subtle px-3 text-xs text-ink-secondary"><FolderOpen className="h-4 w-4 shrink-0 text-ink-muted" /><span className="min-w-0 flex-1 truncate">{folderName}</span><span className="uppercase tracking-wider text-ink-muted">current</span></div>
                    ) : (
                        <div className="rounded-md border border-dashed border-line-subtle bg-subtle px-3 py-3 text-xs text-ink-muted">No folder selected</div>
                    )}
                    <div className="grid gap-2 sm:grid-cols-2">
                        {onRescan ? <ManageOptionButton onClick={onRescan}>Rescan folder</ManageOptionButton> : null}
                        {onReanalyze ? <ManageOptionButton onClick={onReanalyze} accent>Reanalyze image AI</ManageOptionButton> : null}
                    </div>
                </div>
            </CollapsibleSection>
        </>
    );
}

function LibrarySharingPanel({
    active,
    fotosModel,
    onOpenGalleryInvitation,
    collections,
    onRenameCollection,
    onDeleteCollection,
    clusters,
    galleryShareInvite,
    creatingGalleryShareInvite,
    onCreateGalleryShareInvite,
    onRevokeGalleryShareInvite,
    sharePeerOptions,
    gallerySharePersonIds,
    collectionSharePersonIds,
    clusterSharePersonIds,
    receivedShareScopes,
    onGalleryShareChange,
    onCollectionShareChange,
    onClusterShareChange,
}: {
    active: boolean;
    fotosModel?: FotosModel | null;
    onOpenGalleryInvitation: (url: string) => void;
    collections: FotosCollectionSummary[];
    onRenameCollection: (collectionId: string, name: string) => void;
    onDeleteCollection: (collectionId: string) => void;
    clusters: FaceClusterSummary[];
    galleryShareInvite?: {
        url: string;
        pin: string;
        sharedCount?: number;
        payload: {
            expiresAt: string;
        };
    } | null;
    creatingGalleryShareInvite?: boolean;
    onCreateGalleryShareInvite?: () => Promise<void> | void;
    onRevokeGalleryShareInvite?: () => void;
    sharePeerOptions: SharePeerOption[];
    gallerySharePersonIds: string[];
    collectionSharePersonIds: Record<string, string[]>;
    clusterSharePersonIds: Record<string, string[]>;
    receivedShareScopes: ReceivedFotosShareScope[];
    onGalleryShareChange: (personIds: string[]) => Promise<void> | void;
    onCollectionShareChange: (collectionId: string, personIds: string[]) => Promise<void> | void;
    onClusterShareChange: (clusterId: string, personIds: string[]) => Promise<void> | void;
}) {
    const [clusterShareQuery, setClusterShareQuery] = useState('');
    const normalizedClusterShareQuery = clusterShareQuery.trim().toLocaleLowerCase();
    const matchingSharingClusters = normalizedClusterShareQuery
        ? clusters.filter(cluster => cluster.label.toLocaleLowerCase().includes(normalizedClusterShareQuery))
        : clusters;
    const visibleSharingClusters = matchingSharingClusters.slice(0, 50);
    const outgoingScopeCount = Number(gallerySharePersonIds.length > 0)
        + Object.values(collectionSharePersonIds).filter(personIds => personIds.length > 0).length
        + Object.values(clusterSharePersonIds).filter(personIds => personIds.length > 0).length;
    const activeReceivedCount = receivedShareScopes.filter(scope => scope.status === 'active').length;

    return (
        <>
            <SectionLabel>Sharing</SectionLabel>
            <CollapsibleSection label="Receive invitation">
                <ReceiveInvitation active={active} pairing={fotosModel?.connectionModule?.connectionPlan}
                    onOpenGalleryInvitation={onOpenGalleryInvitation} />
            </CollapsibleSection>
            <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-line-subtle bg-subtle p-3"><div className="text-lg font-semibold text-ink">{outgoingScopeCount}</div><div className="text-xs text-ink-muted">outgoing scopes</div></div>
                <div className="rounded-lg border border-line-subtle bg-subtle p-3"><div className="text-lg font-semibold text-ink">{activeReceivedCount}</div><div className="text-xs text-ink-muted">received scopes</div></div>
            </div>
            <CollapsibleSection label="Share gallery">
                <div className="space-y-2">
                    {onCreateGalleryShareInvite && (
                        <button
                            type="button"
                            disabled={creatingGalleryShareInvite}
                            onClick={() => {
                                void onCreateGalleryShareInvite();
                            }}
                            className={`flex w-full items-center justify-center gap-2 rounded-md border px-2.5 py-1.5 text-xs uppercase tracking-[0.16em] transition-colors ${
                                creatingGalleryShareInvite
                                    ? 'border-line-subtle bg-subtle text-ink-muted cursor-wait'
                                    : 'border-accent-border bg-accent-soft text-accent hover:bg-accent-soft'
                            }`}
                        >
                            <Link className="h-3 w-3" />
                            {creatingGalleryShareInvite ? 'Creating link' : 'Create share link'}
                        </button>
                    )}
                    {galleryShareInvite && onRevokeGalleryShareInvite ? (
                        <ShareInviteCard invite={galleryShareInvite} onRevoke={onRevokeGalleryShareInvite} />
                    ) : null}
                    <div className="pt-1">
                        <div className="mb-1 text-xs uppercase tracking-[0.16em] text-ink-muted">Existing people</div>
                        <ShareWithField
                            value={gallerySharePersonIds}
                            peers={sharePeerOptions}
                            onChange={onGalleryShareChange}
                            emptyLabel="No gallery peers selected"
                        />
                    </div>
                </div>
            </CollapsibleSection>

            <CollapsibleSection label="Collection Sharing" defaultOpen={collections.length > 0}>
                {collections.length === 0 ? (
                    <div className="rounded-md border border-dashed border-line-subtle px-2.5 py-2 text-xs text-ink-muted">
                        Create collections in Browse to manage sharing here.
                    </div>
                ) : (
                    <div className="space-y-3">
                        {collections.map(collection => (
                            <ManageCollectionShareRow
                                key={collection.id}
                                collection={collection}
                                peers={sharePeerOptions}
                                sharePersonIds={collectionSharePersonIds[collection.id] ?? []}
                                onRename={onRenameCollection}
                                onDelete={onDeleteCollection}
                                onShareChange={personIds => onCollectionShareChange(collection.id, personIds)}
                            />
                        ))}
                    </div>
                )}
            </CollapsibleSection>

            <CollapsibleSection label="People sharing" defaultOpen={false}>
                {clusters.length === 0 ? (
                    <div className="rounded-md border border-dashed border-line-subtle px-3 py-3 text-xs text-ink-muted">
                        No named people yet.
                    </div>
                ) : (
                    <div className="space-y-3">
                        <label className="block">
                            <span className="sr-only">Search people sharing scopes</span>
                            <input type="search" value={clusterShareQuery} onChange={event => setClusterShareQuery(event.target.value)} placeholder="Search people…" className="min-h-11 w-full rounded-md border border-line bg-field px-3 text-xs text-ink outline-none placeholder:text-ink-muted focus:border-accent" />
                        </label>
                        <div className="text-xs text-ink-muted">Showing {visibleSharingClusters.length} of {matchingSharingClusters.length} matching people</div>
                        {visibleSharingClusters.map(cluster => (
                            <ManageClusterShareRow
                                key={cluster.clusterId}
                                cluster={cluster}
                                peers={sharePeerOptions}
                                sharePersonIds={clusterSharePersonIds[cluster.clusterId] ?? []}
                                onShareChange={personIds => onClusterShareChange(cluster.clusterId, personIds)}
                            />
                        ))}
                        {visibleSharingClusters.length === 0 ? <div className="rounded-md border border-dashed border-line-subtle px-3 py-3 text-xs text-ink-muted">No people match this search.</div> : null}
                    </div>
                )}
            </CollapsibleSection>

            <CollapsibleSection label="Received" defaultOpen={receivedShareScopes.length > 0}>
                {receivedShareScopes.length === 0 ? (
                    <div className="rounded-md border border-dashed border-line-subtle px-3 py-3 text-xs text-ink-muted">No certificate-backed shares received.</div>
                ) : (
                    <div className="space-y-2">
                        {receivedShareScopes.map(scope => (
                            <div key={scope.certificateIdHash} className="rounded-md border border-line-subtle bg-subtle p-3 text-xs">
                                <div className="flex items-start justify-between gap-3">
                                    <div className="min-w-0"><div className="truncate font-medium text-ink">{scope.scope.kind} · {scope.scope.id}</div><div className="truncate text-ink-muted">from {scope.issuer.slice(0, 16)}…{scope.photoCount !== null ? ` · ${scope.photoCount} photos` : ''}</div></div>
                                    <span className={`rounded-full px-2 py-1 ${scope.status === 'active' ? 'bg-success-soft text-success' : scope.status === 'revoked' ? 'bg-subtle text-ink-secondary' : 'bg-warning-soft text-warning'}`}>{scope.status === 'active' ? 'Verified' : scope.status === 'revoked' ? 'Revoked' : 'Invalid'}</span>
                                </div>
                                {scope.status === 'revoked' ? <p className="mt-2 text-ink-muted">Future updates stopped. Photos already stored locally remain.</p> : null}
                                {scope.invalidReason ? <p className="mt-2 text-warning">{scope.invalidReason}</p> : null}
                            </div>
                        ))}
                    </div>
                )}
            </CollapsibleSection>
        </>
    );
}

function LibraryConfigPanel({
    settings,
    onUpdateStorage,
    canClaimAuthorshipOnIngest,
    claimAuthorshipOnIngest,
    onClaimAuthorshipOnIngestChange,
    llmComparisonPhoto,
    llmComparisonPhotoLabel,
}: {
    settings: FotosSettings;
    onUpdateStorage: (updates: Partial<FotosSettings['storage']>) => void;
    canClaimAuthorshipOnIngest: boolean;
    claimAuthorshipOnIngest: boolean;
    onClaimAuthorshipOnIngestChange: (enabled: boolean) => void;
    llmComparisonPhoto?: PhotoEntry | null;
    llmComparisonPhotoLabel?: string;
}) {
    return (
        <>
            <SectionLabel>Ingestion</SectionLabel>

            {canClaimAuthorshipOnIngest && (
                <label className="flex items-start gap-2 rounded-md border border-line-subtle bg-subtle px-2.5 py-2">
                    <input
                        type="checkbox"
                        checked={claimAuthorshipOnIngest}
                        onChange={event => onClaimAuthorshipOnIngestChange(event.target.checked)}
                        className="mt-0.5 h-3.5 w-3.5 accent-accent"
                    />
                    <div className="space-y-1">
                        <div className="text-xs text-ink">Claim authorship on ingest</div>
                        <p className="text-xs leading-relaxed text-ink-muted">
                            Sign each imported image hash with this fotos identity so authenticity proof ships with shared photos.
                        </p>
                    </div>
                </label>
            )}

            <div>
                <label className="text-xs text-ink-muted mb-1 block">Default mode</label>
                <select
                    value={settings.storage.defaultMode}
                    onChange={e => onUpdateStorage({ defaultMode: e.target.value as StorageMode })}
                    className="w-full bg-subtle border border-line-subtle text-xs text-ink-secondary px-2.5 py-1.5 rounded-md focus:outline-none cursor-pointer"
                >
                    <option value="reference">Reference</option>
                    <option value="metadata">Metadata</option>
                    <option value="ingest">Ingest</option>
                </select>
            </div>

            <div className="p-2.5 bg-subtle rounded-md text-xs text-ink-muted space-y-0.5">
                <p><span className="text-warning font-mono">R</span> Reference — pointer to file</p>
                <p><span className="text-info font-mono">M</span> Metadata — EXIF + thumbnail</p>
                <p><span className="text-green-400/60 font-mono">I</span> Ingest — full blob copy</p>
            </div>

            {import.meta.env.DEV && (
                <>
                    <SectionLabel>AI Audit</SectionLabel>
                    <LLMComparisonPanel
                        photo={llmComparisonPhoto ?? null}
                        photoSourceLabel={llmComparisonPhotoLabel ?? 'photo'}
                    />
                </>
            )}
        </>
    );
}

function ManageOptionButton({
    children,
    onClick,
    accent = false,
}: {
    children: React.ReactNode;
    onClick: () => void;
    accent?: boolean;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            className={`min-h-11 w-full rounded-md border px-3 py-2 text-left text-xs transition-colors ${
                accent
                    ? 'border-accent-border bg-accent-soft text-accent hover:bg-accent-soft hover:text-accent'
                    : 'border-line-subtle bg-subtle text-ink-muted hover:bg-hover hover:text-ink'
            }`}
        >
            {children}
        </button>
    );
}

function ManageCollectionShareRow({
    collection,
    peers,
    sharePersonIds,
    onRename,
    onDelete,
    onShareChange,
}: {
    collection: FotosCollectionSummary;
    peers: SharePeerOption[];
    sharePersonIds: string[];
    onRename: (collectionId: string, name: string) => void;
    onDelete: (collectionId: string) => void;
    onShareChange: (personIds: string[]) => Promise<void> | void;
}) {
    return (
        <div className="space-y-2 rounded-md border border-line-subtle bg-subtle px-2.5 py-2">
            <div className="flex items-start gap-2">
                <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-line-subtle bg-field text-xs font-semibold text-ink-muted">
                    {collection.photoCount}
                </div>
                <div className="min-w-0 flex-1">
                    <InlineRenameField
                        value={collection.name}
                        fallback={collection.name}
                        placeholder="Name this collection"
                        onSubmit={name => onRename(collection.id, name)}
                        labelClassName="truncate text-xs text-ink"
                    />
                    <div className="text-xs text-ink-muted">
                        {collection.photoCount} photo{collection.photoCount === 1 ? '' : 's'} · {collection.faceCount} face{collection.faceCount === 1 ? '' : 's'}
                    </div>
                </div>
                <button
                    type="button"
                    onClick={() => onDelete(collection.id)}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-danger-soft hover:text-danger"
                    aria-label={`Delete collection ${collection.name}`}
                    title="Delete collection"
                >
                    <Trash2 className="h-3.5 w-3.5" />
                </button>
            </div>
            <ShareWithField
                value={sharePersonIds}
                peers={peers}
                onChange={onShareChange}
                emptyLabel="No collection peers selected"
            />
        </div>
    );
}

function ManageClusterShareRow({
    cluster,
    peers,
    sharePersonIds,
    onShareChange,
}: {
    cluster: FaceClusterSummary;
    peers: SharePeerOption[];
    sharePersonIds: string[];
    onShareChange: (personIds: string[]) => Promise<void> | void;
}) {
    return (
        <div className="space-y-2 rounded-md border border-line-subtle bg-subtle px-2.5 py-2">
            <div className="space-y-0.5">
                <div className="truncate text-xs text-ink">{cluster.label}</div>
                <div className="text-xs text-ink-muted">
                    {cluster.photoCount} photo{cluster.photoCount === 1 ? '' : 's'} · {cluster.faceCount} face{cluster.faceCount === 1 ? '' : 's'}
                    {cluster.memberClusterIds.length > 1 ? ` · ${cluster.memberClusterIds.length} clusters` : ''}
                </div>
            </div>
            <ShareWithField
                value={sharePersonIds}
                peers={peers}
                onChange={onShareChange}
                emptyLabel="No cluster peers selected"
            />
        </div>
    );
}

function SettingsTab({
    active,
    settings,
    onUpdateStorage,
    onUpdateDisplay,
    onUpdateDeviceName,
    onUpdateAnalysis,
    acceptSharing,
    onAcceptSharingChange,
    historyEnabled,
    historyReady,
    historyCurrentEventId,
    historyBranchTree,
    historyVisibleEntryCount,
    historyBranchCount,
    onHistoryEnabledChange,
    onHistoryNavigate,
    onHistoryDelete,
    currentFolderName,
    fotosModel,
    showOnboarding,
    onDismissOnboarding,
}: {
    active: boolean;
    settings: FotosSettings;
    onUpdateStorage: (updates: Partial<FotosSettings['storage']>) => void;
    onUpdateDisplay: (updates: Partial<DisplaySettings>) => void;
    onUpdateDeviceName: (name: string) => void;
    onUpdateAnalysis: (updates: Partial<FotosSettings['analysis']>) => void;
    acceptSharing: boolean;
    onAcceptSharingChange: (enabled: boolean) => void;
    historyEnabled: boolean;
    historyReady: boolean;
    historyCurrentEventId: string;
    historyBranchTree: FotosHistoryBranchNode[];
    historyVisibleEntryCount: number;
    historyBranchCount: number;
    onHistoryEnabledChange: (enabled: boolean) => void;
    onHistoryNavigate: (eventId: string) => void;
    onHistoryDelete: (eventId: string) => void;
    currentFolderName?: string | null;
    fotosModel: FotosModel | null;
    showOnboarding?: boolean;
    onDismissOnboarding?: () => void;
}) {
    const { deviceSettings, updateDeviceSettings } = useDeviceSettings(fotosModel);

    const settingsSections = [
        { id: 'settings-appearance', label: 'Appearance' },
        { id: 'settings-identity', label: 'Identity' },
        { id: 'settings-storage', label: 'Storage' },
        { id: 'settings-data', label: 'Data' },
        { id: 'settings-imageai', label: 'Image AI' },
        { id: 'settings-history', label: 'Saved places' },
        { id: 'settings-devices', label: 'Devices' },
        { id: 'settings-refinio', label: 'Refinio' },
        ...(import.meta.env.DEV ? [{ id: 'settings-qa', label: 'QA runner' }] : []),
    ] as const;

    const [activeSection, setActiveSection] = useState<string>(settingsSections[0].id);
    const sectionRefs = useRef<Map<string, HTMLDivElement>>(new Map());
    const scrollContainerRef = useRef<HTMLDivElement | null>(null);
    const isScrollingRef = useRef(false);

    const setSectionRef = useCallback((id: string, el: HTMLDivElement | null) => {
        if (el) {
            sectionRefs.current.set(id, el);
        } else {
            sectionRefs.current.delete(id);
        }
    }, []);

    // IntersectionObserver to track which section is in view
    useEffect(() => {
        const container = scrollContainerRef.current;
        if (!container) return;

        const observer = new IntersectionObserver(
            (entries) => {
                if (isScrollingRef.current) return;
                // Find the topmost visible section
                const visible = entries
                    .filter(e => e.isIntersecting)
                    .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
                if (visible.length > 0) {
                    const id = visible[0].target.getAttribute('id');
                    if (id) setActiveSection(id);
                }
            },
            {
                root: container,
                rootMargin: '-8px 0px -60% 0px',
                threshold: 0,
            },
        );

        for (const [, el] of sectionRefs.current) {
            observer.observe(el);
        }

        return () => observer.disconnect();
    }, []);

    const scrollToSection = useCallback((sectionId: string) => {
        const el = sectionRefs.current.get(sectionId);
        if (!el) return;
        setActiveSection(sectionId);
        isScrollingRef.current = true;
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        // Reset scrolling flag after animation completes
        setTimeout(() => { isScrollingRef.current = false; }, 500);
    }, []);

    return (
        <div className="flex flex-col -m-3 min-h-0">
            {/* Sticky pill navigation */}
            <div className="sticky top-0 z-10 bg-panel border-b border-line-subtle px-3 py-2">
                <div className="flex gap-1 overflow-x-auto scrollbar-none" aria-label="Settings sections">
                    {settingsSections.map(section => (
                        <button
                            key={section.id}
                            onClick={() => scrollToSection(section.id)}
                            className={`shrink-0 text-xs font-medium px-2.5 py-1 rounded-full transition-colors ${
                                activeSection === section.id
                                    ? 'bg-hover text-ink'
                                    : 'text-ink-muted hover:text-ink'
                            }`}
                        >
                            {section.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* Scrollable settings content */}
            <div ref={scrollContainerRef} className="flex-1 overflow-y-auto p-3 space-y-4">
                <div id="settings-appearance" ref={el => setSectionRef('settings-appearance', el)}>
                    <CollapsibleSection label="Appearance" defaultOpen>
                        <SkinSwitcher
                            variant="panel"
                            skin={settings.display.skin}
                            colorMode={settings.display.colorMode}
                            onSkinChange={skin => onUpdateDisplay({ skin })}
                            onColorModeChange={colorMode => onUpdateDisplay({ colorMode })}
                        />
                    </CollapsibleSection>
                </div>

                <div className="border-t border-line-subtle pt-4 mt-2" />

                <div id="settings-identity" ref={el => setSectionRef('settings-identity', el)}>
                    <FotosSettingsPanel
                        active={active}
                        model={fotosModel}
                        acceptSharing={acceptSharing}
                        onAcceptSharingChange={onAcceptSharingChange}
                    />
                </div>

                <div className="border-t border-line-subtle pt-4 mt-2" />

                <div id="settings-storage" ref={el => setSectionRef('settings-storage', el)}>
                    <CollapsibleSection label="Storage" defaultOpen={false}>
                        <SmallField label="Blob directory">
                            <input
                                type="text"
                                value={settings.storage.blobDir}
                                onChange={e => onUpdateStorage({ blobDir: e.target.value })}
                                className="sidebar-input"
                            />
                        </SmallField>

                        <SmallField label="Thumbnail directory">
                            <input
                                type="text"
                                value={settings.storage.thumbDir}
                                onChange={e => onUpdateStorage({ thumbDir: e.target.value })}
                                className="sidebar-input"
                            />
                        </SmallField>

                        <SmallField label="Thumb size (px)">
                            <input
                                type="number"
                                value={settings.storage.thumbSize}
                                onChange={e => onUpdateStorage({ thumbSize: parseInt(e.target.value) || 400 })}
                                className="sidebar-input w-20"
                                min={100} max={1200} step={100}
                            />
                        </SmallField>

                        <SmallField label="Quota (MB, 0 = unlimited)">
                            <input
                                type="number"
                                value={settings.storage.quotaMb}
                                onChange={e => onUpdateStorage({ quotaMb: parseInt(e.target.value) || 0 })}
                                className="sidebar-input w-20"
                                min={0} step={100}
                            />
                        </SmallField>

                        <SmallField label="Min copies before drop">
                            <input
                                type="number"
                                value={settings.storage.minCopies}
                                onChange={e => onUpdateStorage({ minCopies: parseInt(e.target.value) || 1 })}
                                className="sidebar-input w-16"
                                min={1} max={10}
                            />
                        </SmallField>

                        <label className="flex items-start gap-2 rounded-md border border-line-subtle bg-subtle px-2.5 py-2">
                            <input
                                type="checkbox"
                                checked={settings.storage.keepVersionHistory}
                                onChange={event => onUpdateStorage({ keepVersionHistory: event.target.checked })}
                                className="mt-0.5 h-3.5 w-3.5 accent-accent"
                            />
                            <div className="space-y-1">
                                <div className="text-xs text-ink">Keep version history</div>
                                <p className="text-xs leading-relaxed text-ink-muted">
                                    Only the latest metadata version is kept by default. Enable to retain edit history in ONE storage.
                                </p>
                            </div>
                        </label>
                    </CollapsibleSection>
                </div>

                <div id="settings-data" ref={el => setSectionRef('settings-data', el)}>
                    <CollapsibleSection label="Data" defaultOpen={false}>
                        <CollapsibleSection label="Amazon" defaultOpen>
                            <AmazonDataSettings />
                        </CollapsibleSection>
                    </CollapsibleSection>
                </div>

                <div id="settings-imageai" ref={el => setSectionRef('settings-imageai', el)}>
                    <CollapsibleSection label="Image AI">
                        <label className="flex items-start gap-2 rounded-md border border-line-subtle bg-subtle px-2.5 py-2">
                            <input
                                type="checkbox"
                                checked={settings.analysis.faceAnalyticsEnabled}
                                onChange={event => onUpdateAnalysis({ faceAnalyticsEnabled: event.target.checked })}
                                className="mt-0.5 h-3.5 w-3.5 accent-accent"
                            />
                            <div className="space-y-1">
                                <div className="text-xs text-ink">Enable face analytics</div>
                                <p className="text-xs leading-relaxed text-ink-muted">
                                    Download face models only when you choose to use people clustering and similar-face search.
                                </p>
                            </div>
                        </label>

                        {showOnboarding && (
                            <div className="relative bg-accent text-ink-on-accent p-3 rounded-lg shadow-float mt-2 animate-[viewFadeIn_300ms_ease] z-50">
                                <div className="flex items-start justify-between gap-2">
                                    <div>
                                        <p className="font-semibold text-xs mb-0.5">👤 Face & AI Analytics</p>
                                        <p className="text-xs opacity-90 leading-tight">Enable face analytics here to cluster people and enable facial search.</p>
                                    </div>
                                    <button type="button" onClick={onDismissOnboarding} className="opacity-70 hover:opacity-100 text-xs font-bold shrink-0">✕</button>
                                </div>
                            </div>
                        )}

                        <label className="flex items-start gap-2 rounded-md border border-line-subtle bg-subtle px-2.5 py-2">
                            <input
                                type="checkbox"
                                checked={settings.analysis.semanticSearchEnabled}
                                onChange={event => onUpdateAnalysis({ semanticSearchEnabled: event.target.checked })}
                                className="mt-0.5 h-3.5 w-3.5 accent-accent"
                            />
                            <div className="space-y-1">
                                <div className="text-xs text-ink">Enable semantic search</div>
                                <p className="text-xs leading-relaxed text-ink-muted">
                                    Download the multimodal search model only when you want meaning-based search.
                                </p>
                            </div>
                        </label>

                    </CollapsibleSection>
                </div>

                <div id="settings-history" ref={el => setSectionRef('settings-history', el)}>
                    <CollapsibleSection label="Saved places" defaultOpen={historyEnabled || historyVisibleEntryCount > 0}>
                        <label className="flex items-start gap-2 rounded-md border border-line-subtle bg-subtle px-2.5 py-2">
                            <input
                                type="checkbox"
                                checked={historyEnabled}
                                onChange={event => onHistoryEnabledChange(event.target.checked)}
                                className="mt-0.5 h-3.5 w-3.5 accent-accent"
                            />
                            <div className="space-y-1">
                                <div className="text-xs text-ink">Remember places as you browse</div>
                                <p className="text-xs leading-relaxed text-ink-muted">
                                    Save gallery locations in synced settings so your trusted devices can resume where you left off.
                                </p>
                            </div>
                        </label>

                        <div className="rounded-md bg-subtle px-2.5 py-2 text-xs text-ink-muted">
                            {historyReady
                                ? `${historyVisibleEntryCount} saved place${historyVisibleEntryCount === 1 ? '' : 's'} across ${historyBranchCount} branch${historyBranchCount === 1 ? '' : 'es'}`
                                : 'Loading synced history...'}
                        </div>

                        {!historyEnabled && historyVisibleEntryCount > 0 && (
                            <div className="text-xs leading-relaxed text-ink-muted">
                                Recording is paused. Existing branches stay available until you delete them.
                            </div>
                        )}

                        {historyVisibleEntryCount === 0 ? (
                            <div className="rounded-md border border-dashed border-line-subtle px-2.5 py-2 text-xs text-ink-muted">
                                {historyEnabled ? 'Open folders and follow breadcrumbs to start a shared history.' : 'Enable recording to save breadcrumb branches here.'}
                            </div>
                        ) : (
                            <div className="space-y-1.5">
                                {historyBranchTree.map(node => (
                                    <HistoryBranchRow
                                        key={node.entry.eventId}
                                        node={node}
                                        depth={0}
                                        currentEventId={historyCurrentEventId}
                                        currentFolderName={currentFolderName ?? null}
                                        onNavigate={onHistoryNavigate}
                                        onDelete={onHistoryDelete}
                                    />
                                ))}
                            </div>
                        )}
                    </CollapsibleSection>
                </div>

                <div id="settings-devices" ref={el => setSectionRef('settings-devices', el)}>
                    <DevicesSettingsSection
                        name={settings.device.name}
                        settings={deviceSettings}
                        model={fotosModel}
                        onUpdateName={onUpdateDeviceName}
                        onUpdateSettings={updateDeviceSettings}
                    />
                </div>

                <div className="border-t border-line-subtle pt-4 mt-2" />

                <div id="settings-refinio" ref={el => setSectionRef('settings-refinio', el)}>
                    <CollapsibleSection label="Refinio — Releases" defaultOpen={false}>
                        <RefinioReleasesPanel
                            settings={fotosModel?.settingsPlan}
                            defaultProduct="vger"
                            compact
                        />
                    </CollapsibleSection>
                </div>

                {import.meta.env.DEV ? (
                    <div id="settings-qa" ref={el => setSectionRef('settings-qa', el)}>
                        <FotosTestRunnerPanel />
                    </div>
                ) : null}
            </div>
        </div>
    );
}

function DevicesSettingsSection({
    name,
    settings,
    model,
    onUpdateName,
    onUpdateSettings,
}: {
    name: string;
    settings: FotosDeviceSettings;
    model: FotosModel | null;
    onUpdateName: (name: string) => void;
    onUpdateSettings: (updates: Partial<FotosDeviceSettings>) => void;
}) {
    const discoveryDisplayName = settings.discoveryIdentity?.displayName ?? '';

    const updateDiscoveryDisplayName = (displayName: string) => {
        const nextDiscoveryIdentity = { ...(settings.discoveryIdentity ?? {}) };
        if (displayName.trim().length > 0) {
            nextDiscoveryIdentity.displayName = displayName;
        } else {
            delete nextDiscoveryIdentity.displayName;
        }

        onUpdateSettings({
            discoveryIdentity: nextDiscoveryIdentity,
        });
    };

    return (
        <CollapsibleSection label="Devices">
            {model?.settingsPlan && <ConnectionInfoSyncSettings settings={model.settingsPlan} />}
            <SmallField label="Device name">
                <input
                    type="text"
                    value={name}
                    onChange={e => onUpdateName(e.target.value)}
                    className="sidebar-input"
                />
            </SmallField>

            <SettingsCheckbox
                checked={settings.discoveryEnabled}
                label="Local discovery"
                detail="mDNS peer discovery on the local network."
                onChange={checked => onUpdateSettings({ discoveryEnabled: checked })}
            />

            <SettingsCheckbox
                checked={settings.autoConnect}
                label="Auto-connect"
                detail="Connect to trusted devices when discovery finds them."
                onChange={checked => onUpdateSettings({ autoConnect: checked })}
            />

            <SettingsCheckbox
                checked={settings.addOnlyConnectedDevices}
                label="Add only connected devices"
                detail="Keep device lists limited to peers that have connected."
                onChange={checked => onUpdateSettings({ addOnlyConnectedDevices: checked })}
            />

            <SettingsCheckbox
                checked={settings.showOfflineDevices}
                label="Show offline devices"
                detail="Keep known devices visible after they go offline."
                onChange={checked => onUpdateSettings({ showOfflineDevices: checked })}
            />

            <SettingsCheckbox
                checked={settings.autoTrustKnownPersonDevices}
                label="Auto-trust known devices"
                detail="Trust new devices from known people during discovery."
                onChange={checked => onUpdateSettings({ autoTrustKnownPersonDevices: checked })}
            />

            <SmallField label="Discovery timeout (ms)">
                <input
                    type="number"
                    value={settings.discoveryTimeout}
                    onChange={e => onUpdateSettings({ discoveryTimeout: Math.max(1000, parseInt(e.target.value, 10) || 1000) })}
                    className="sidebar-input w-28"
                    min={1000}
                    step={1000}
                />
            </SmallField>

            <SmallField label="Profile visibility">
                <select
                    value={settings.profileVisibility}
                    onChange={e => onUpdateSettings({
                        profileVisibility: e.target.value as FotosDeviceSettings['profileVisibility'],
                    })}
                    className="sidebar-input"
                >
                    <option value="minimal">Name only</option>
                    <option value="full">Full profile</option>
                </select>
            </SmallField>

            <SmallField label="Discovery display name">
                <input
                    type="text"
                    value={discoveryDisplayName}
                    onChange={e => updateDiscoveryDisplayName(e.target.value)}
                    className="sidebar-input"
                    placeholder={name}
                />
            </SmallField>
        </CollapsibleSection>
    );
}

function SettingsCheckbox({
    checked,
    label,
    detail,
    onChange,
}: {
    checked: boolean;
    label: string;
    detail: string;
    onChange: (checked: boolean) => void;
}) {
    return (
        <label className="flex items-start gap-2 rounded-md border border-line-subtle bg-subtle px-2.5 py-2">
            <input
                type="checkbox"
                checked={checked}
                onChange={event => onChange(event.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 accent-accent"
            />
            <div className="space-y-1">
                <div className="text-xs text-ink">{label}</div>
                <p className="text-xs leading-relaxed text-ink-muted">{detail}</p>
            </div>
        </label>
    );
}

function SmallField({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <label className="block">
            <span className="text-xs text-ink-muted mb-0.5 block">{label}</span>
            {children}
        </label>
    );
}

function HistoryBranchRow({
    node,
    depth,
    currentEventId,
    currentFolderName,
    onNavigate,
    onDelete,
}: {
    node: FotosHistoryBranchNode;
    depth: number;
    currentEventId: string;
    currentFolderName: string | null;
    onNavigate: (eventId: string) => void;
    onDelete: (eventId: string) => void;
}) {
    const label = node.entry.breadcrumbs[node.entry.breadcrumbs.length - 1]
        ?? node.entry.folderName
        ?? node.entry.state.folderName
        ?? 'Library';
    const trail = node.entry.breadcrumbs.join(' / ');
    const folderName = node.entry.folderName ?? node.entry.state.folderName ?? '';
    const canNavigate = folderName.length > 0
        ? folderName === (currentFolderName ?? '')
        : currentFolderName === null;
    const isCurrent = node.entry.eventId === currentEventId;

    return (
        <div className="space-y-1">
            <div
                className="rounded-md border border-line-subtle bg-subtle px-2.5 py-2"
                style={{ marginLeft: `${depth * 14}px` }}
            >
                <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                        <div className="truncate text-xs text-ink">
                            {label}
                        </div>
                        <div className="truncate text-xs text-ink-muted">
                            {trail || folderName || 'Library'}
                        </div>
                        <div className="text-xs text-ink-muted">
                            {new Date(node.entry.createdAt).toLocaleString()}
                        </div>
                        {!canNavigate && (
                            <div className="text-xs leading-relaxed text-ink-muted">
                                Open {folderName || 'this folder'} to restore this branch.
                            </div>
                        )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        <button
                            type="button"
                            onClick={() => onNavigate(node.entry.eventId)}
                            disabled={!canNavigate || isCurrent}
                            className={`rounded-md px-2 py-1 text-xs transition-colors ${
                                isCurrent
                                    ? 'bg-accent-soft text-accent'
                                    : canNavigate
                                        ? 'bg-subtle text-ink-muted hover:bg-hover hover:text-ink'
                                        : 'bg-subtle text-ink-muted cursor-not-allowed'
                            }`}
                        >
                            {isCurrent ? 'Current' : 'Open'}
                        </button>
                        <button
                            type="button"
                            onClick={() => onDelete(node.entry.eventId)}
                            className="flex h-11 w-11 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-danger-soft hover:text-danger"
                            aria-label={`Delete history entry ${label}`}
                        >
                            <Trash2 className="w-3 h-3" />
                        </button>
                    </div>
                </div>
            </div>

            {node.children.map(child => (
                <HistoryBranchRow
                    key={child.entry.eventId}
                    node={child}
                    depth={depth + 1}
                    currentEventId={currentEventId}
                    currentFolderName={currentFolderName}
                    onNavigate={onNavigate}
                    onDelete={onDelete}
                />
            ))}
        </div>
    );
}
