import { useState } from 'react';
import {
  FolderOpen,
  HardDrive,
  Monitor,
  Moon,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sun,
  Trash2,
} from 'lucide-react';
import {
  AMAZON_PHOTOS_LINKS,
  AMAZON_PHOTOS_NOTICE,
  AMAZON_PHOTOS_PLATFORM_GUIDES,
  FOTOS_COLOR_MODES,
  FOTOS_SKINS,
  type DisplaySettings,
  type FotosColorMode,
  type FotosSettings,
  type FotosSkin,
  type StorageMode,
} from '@refinio/fotos.ui';
import type {
  FotosCoreStatus,
  FotosCubeAppearance,
  FotosIngestStatus,
  FotosLibraryRoot,
  FotosSystemInfo,
  LanPeerInfo,
} from '../../shared/ipc-types';

type Tab = 'browse' | 'libraries' | 'settings';

interface SidebarProps {
  tags: [string, number][];
  activeTag: string | null;
  onTagClick: (tag: string | null) => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  photoCount: number;
  totalCount: number;
  libraries: FotosLibraryRoot[];
  activeLibraryPath: string | null;
  ingestStatus: FotosIngestStatus | null;
  coreStatus: FotosCoreStatus | null;
  lanPeers: LanPeerInfo[];
  systemInfo: FotosSystemInfo | null;
  settings: FotosSettings;
  appearance: FotosCubeAppearance;
  lanStreamingEnabled: boolean;
  onOpenFolder: () => void;
  onSelectLibrary: (path: string) => void;
  onRemoveLibrary: (path: string) => void;
  onStartIngest: () => void;
  onPauseIngest: () => void;
  onResumeIngest: () => void;
  onRescan: () => void;
  onUpdateStorage: (updates: Partial<FotosSettings['storage']>) => void;
  onUpdateDisplay: (updates: Partial<DisplaySettings>) => void;
  onUpdateDeviceName: (name: string) => void;
  onUpdateSkin: (skin: FotosSkin) => void;
  onUpdateColorMode: (mode: FotosColorMode) => void;
  onUpdateLanStreaming: (enabled: boolean) => void;
}

export function Sidebar(props: SidebarProps) {
  const [tab, setTab] = useState<Tab>('browse');

  return (
    <aside className="flex h-full w-72 shrink-0 flex-col border-l border-line-subtle bg-panel text-ink">
      <div className="flex border-b border-line-subtle">
        <TabBtn active={tab === 'browse'} onClick={() => setTab('browse')}>
          Browse
        </TabBtn>
        <TabBtn active={tab === 'libraries'} onClick={() => setTab('libraries')}>
          Libraries
        </TabBtn>
        <TabBtn active={tab === 'settings'} onClick={() => setTab('settings')}>
          Settings
        </TabBtn>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-3.5">
        {tab === 'browse' && (
          <>
            <div className="flex items-center justify-between text-xs text-ink-muted">
              <span>
                {props.photoCount === props.totalCount
                  ? `${props.totalCount} photos`
                  : `${props.photoCount} of ${props.totalCount}`}
              </span>
              <button
                type="button"
                onClick={props.onRescan}
                className="inline-flex items-center gap-1 text-[11px] text-ink-muted hover:text-ink"
              >
                <RefreshCw className="h-3 w-3" />
                Rescan
              </button>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
              <input
                type="search"
                placeholder="Search name, tag, camera…"
                value={props.searchQuery}
                onChange={(e) => props.onSearchChange(e.target.value)}
                className="w-full rounded-md border border-line-subtle bg-field py-1.5 pl-8 pr-2.5 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <SectionLabel>Grid Size</SectionLabel>
              <div className="mt-1.5 flex items-center gap-2">
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                <input
                  type="range"
                  min={80}
                  max={360}
                  step={10}
                  value={props.settings.display.thumbScale}
                  onChange={(e) => props.onUpdateDisplay({ thumbScale: Number(e.target.value) })}
                  className="flex-1 accent-[var(--accent)]"
                />
                <span className="w-9 text-right text-[11px] tabular-nums text-ink-muted">
                  {props.settings.display.thumbScale}
                </span>
              </div>
            </div>

            <div>
              <SectionLabel>Sort</SectionLabel>
              <div className="mt-1.5 flex items-center gap-1.5">
                <select
                  value={props.settings.display.sortBy}
                  onChange={(e) =>
                    props.onUpdateDisplay({ sortBy: e.target.value as 'date' | 'name' | 'added' })
                  }
                  className="flex-1 rounded-md border border-line-subtle bg-field px-2 py-1.5 text-xs text-ink focus:border-accent focus:outline-none"
                >
                  <option value="date">Date</option>
                  <option value="name">Name</option>
                  <option value="added">Added</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    props.onUpdateDisplay({
                      sortOrder: props.settings.display.sortOrder === 'asc' ? 'desc' : 'asc',
                    })
                  }
                  className="rounded-md border border-line-subtle bg-subtle px-2.5 py-1.5 text-xs text-ink-secondary hover:bg-hover hover:text-ink"
                >
                  {props.settings.display.sortOrder === 'desc' ? 'Newest' : 'Oldest'}
                </button>
              </div>
            </div>

            {props.tags.length > 0 && (
              <div>
                <SectionLabel>Tags</SectionLabel>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  <TagPill
                    active={!props.activeTag}
                    onClick={() => props.onTagClick(null)}
                    label="All"
                  />
                  {props.tags.map(([tag, count]) => (
                    <TagPill
                      key={tag}
                      active={props.activeTag === tag}
                      onClick={() => props.onTagClick(props.activeTag === tag ? null : tag)}
                      label={`${tag} (${count})`}
                    />
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {tab === 'libraries' && (
          <>
            <div className="flex items-center justify-between">
              <SectionLabel>Photo Folders</SectionLabel>
              <button
                type="button"
                onClick={props.onOpenFolder}
                className="inline-flex items-center gap-1 rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-ink-on-accent hover:bg-accent-hover"
              >
                <FolderOpen className="h-3 w-3" />
                Add Folder
              </button>
            </div>

            {props.libraries.length === 0 ? (
              <p className="rounded-md border border-line-subtle bg-subtle p-3 text-xs text-ink-muted">
                No photo folders attached yet. Add a local folder to index EXIF, generate thumbnails, and browse offline.
              </p>
            ) : (
              <div className="space-y-1.5">
                {props.libraries.map((lib) => {
                  const active = lib.path === props.activeLibraryPath;
                  return (
                    <div
                      key={lib.id}
                      className={`flex items-center gap-2 rounded-md border px-2.5 py-2 text-xs transition-colors ${
                        active
                          ? 'border-accent-border bg-active text-ink'
                          : 'border-line-subtle bg-subtle text-ink-secondary hover:bg-hover'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => props.onSelectLibrary(lib.path)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="truncate font-medium">{lib.name}</div>
                        <div className="truncate font-mono text-[10px] text-ink-muted" title={lib.path}>
                          {lib.path}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => props.onRemoveLibrary(lib.path)}
                        title="Remove from list (files on disk are untouched)"
                        className="p-1 text-ink-muted hover:text-danger"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="space-y-2 border-t border-line-subtle pt-4">
              <SectionLabel>Index & Thumbnails</SectionLabel>
              <p className="text-[11px] leading-relaxed text-ink-muted">
                Generates portable <code className="font-mono">one/index.html</code> indexes and local JPEG thumbnails inside each folder.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {props.ingestStatus?.state === 'running' ? (
                  <button
                    type="button"
                    onClick={props.onPauseIngest}
                    className="inline-flex items-center gap-1.5 rounded-md border border-line bg-subtle px-3 py-1.5 text-xs font-medium text-ink hover:bg-hover"
                  >
                    <Pause className="h-3.5 w-3.5" />
                    Pause Index
                  </button>
                ) : props.ingestStatus?.state === 'paused' ? (
                  <button
                    type="button"
                    onClick={props.onResumeIngest}
                    className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-ink-on-accent hover:bg-accent-hover"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Resume Index
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!props.activeLibraryPath}
                    onClick={props.onStartIngest}
                    className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-ink-on-accent hover:bg-accent-hover disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Index Library
                  </button>
                )}
              </div>
              {props.ingestStatus && (
                <div className="rounded-md border border-line-subtle bg-subtle p-2.5 text-[11px] text-ink-muted space-y-1">
                  <div>
                    State: <span className="font-mono text-ink">{props.ingestStatus.state}</span>
                  </div>
                  <div>
                    Processed: <span className="tabular-nums text-ink">{props.ingestStatus.totalProcessed}</span> /{' '}
                    <span className="tabular-nums">{props.ingestStatus.totalFound}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="space-y-2 border-t border-line-subtle pt-4">
              <SectionLabel>Default Storage Mode</SectionLabel>
              <select
                value={props.settings.storage.defaultMode}
                onChange={(e) => props.onUpdateStorage({ defaultMode: e.target.value as StorageMode })}
                className="sidebar-input"
              >
                <option value="reference">Reference — pointer to file</option>
                <option value="metadata">Metadata — EXIF + thumbnail</option>
                <option value="ingest">Ingest — full blob copy</option>
              </select>
            </div>
          </>
        )}

        {tab === 'settings' && (
          <>
            <div className="space-y-2">
              <SectionLabel>ONE.core Node</SectionLabel>
              <div className="rounded-md border border-line-subtle bg-subtle p-2.5 text-[11px] space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-ink-muted">Status</span>
                  <span
                    className={
                      props.coreStatus?.initialized
                        ? 'font-medium text-success'
                        : props.coreStatus?.error
                          ? 'font-medium text-danger'
                          : 'text-ink-muted'
                    }
                  >
                    {props.coreStatus?.initialized
                      ? 'Active (Node.js)'
                      : props.coreStatus?.error
                        ? 'Error'
                        : 'Starting…'}
                  </span>
                </div>
                {props.coreStatus?.ownerId && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink-muted">Owner</span>
                    <span className="truncate font-mono text-[10px]" title={props.coreStatus.ownerId}>
                      {props.coreStatus.ownerId.slice(0, 14)}…
                    </span>
                  </div>
                )}
                {props.coreStatus?.rangeServerPort && (
                  <div className="flex items-center justify-between">
                    <span className="text-ink-muted">Range Server</span>
                    <span className="font-mono text-[10px]">127.0.0.1:{props.coreStatus.rangeServerPort}</span>
                  </div>
                )}
                {props.coreStatus?.storageDir && (
                  <div className="pt-1 text-[10px] text-ink-muted">
                    <div className="flex items-center gap-1">
                      <HardDrive className="h-3 w-3 shrink-0" />
                      <span className="truncate font-mono" title={props.coreStatus.storageDir}>
                        {props.coreStatus.storageDir}
                      </span>
                    </div>
                  </div>
                )}
                {props.coreStatus?.error && (
                  <p className="pt-1 text-[10px] text-danger">{props.coreStatus.error}</p>
                )}
              </div>
            </div>

            <div className="space-y-2">
              <SectionLabel>Device & LAN</SectionLabel>
              <label className="block">
                <span className="mb-1 block text-[11px] text-ink-muted">Device Name</span>
                <input
                  type="text"
                  value={props.settings.device.name}
                  onChange={(e) => props.onUpdateDeviceName(e.target.value)}
                  className="sidebar-input"
                />
              </label>

              <label className="flex items-center justify-between gap-2 rounded-md border border-line-subtle bg-subtle px-2.5 py-2 text-xs">
                <span>LAN Media Streaming</span>
                <input
                  type="checkbox"
                  checked={props.lanStreamingEnabled}
                  onChange={(e) => props.onUpdateLanStreaming(e.target.checked)}
                />
              </label>

              <div className="rounded-md border border-line-subtle bg-subtle p-2.5 text-[11px]">
                <div className="mb-1.5 flex items-center gap-1.5 font-medium text-ink-secondary">
                  <Radio className="h-3.5 w-3.5" />
                  LAN Peers ({props.lanPeers.length})
                </div>
                {props.lanPeers.length === 0 ? (
                  <p className="text-[10px] text-ink-muted">Listening on local network (UDP 49497)…</p>
                ) : (
                  <ul className="space-y-1">
                    {props.lanPeers.map((peer) => (
                      <li key={peer.id} className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="truncate font-medium text-ink">{peer.deviceName}</span>
                        <span className="font-mono text-ink-muted">{peer.address}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="space-y-2.5 border-t border-line-subtle pt-4">
              <SectionLabel>Appearance</SectionLabel>
              <div className="grid grid-cols-3 gap-1 rounded-lg border border-line-subtle bg-subtle p-1">
                {FOTOS_SKINS.map((item) => {
                  const active = item.id === props.appearance.skin;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => props.onUpdateSkin(item.id)}
                      className={`rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors ${
                        active ? 'bg-accent text-ink-on-accent' : 'text-ink-muted hover:bg-hover hover:text-ink'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-3 gap-1 rounded-lg border border-line-subtle bg-subtle p-1">
                {FOTOS_COLOR_MODES.map((item) => {
                  const active = item.id === props.appearance.colorMode;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => props.onUpdateColorMode(item.id)}
                      className={`inline-flex items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium transition-colors ${
                        active ? 'bg-card text-ink shadow-sm' : 'text-ink-muted hover:bg-hover hover:text-ink'
                      }`}
                    >
                      {item.id === 'light' ? (
                        <Sun className="h-3 w-3" />
                      ) : item.id === 'dark' ? (
                        <Moon className="h-3 w-3" />
                      ) : (
                        <Monitor className="h-3 w-3" />
                      )}
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2 border-t border-line-subtle pt-4">
              <SectionLabel>Data — Amazon Photos</SectionLabel>
              <p className="text-[11px] leading-relaxed text-ink-muted">{AMAZON_PHOTOS_NOTICE}</p>
              <div className="space-y-1">
                {AMAZON_PHOTOS_LINKS.map((link) => (
                  <a
                    key={link.id}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block rounded border border-line-subtle bg-subtle px-2.5 py-1.5 hover:bg-hover"
                  >
                    <div className="text-[11px] font-medium text-ink">{link.label}</div>
                    <div className="text-[10px] text-ink-muted">{link.description}</div>
                  </a>
                ))}
              </div>
              <div className="space-y-1.5">
                {AMAZON_PHOTOS_PLATFORM_GUIDES.map((guide) => (
                  <div key={guide.id} className="space-y-0.5 rounded border border-line-subtle bg-subtle px-2.5 py-2">
                    <div className="text-[11px] font-medium text-ink">{guide.label}</div>
                    <p className="text-[10px] text-ink-muted">{guide.summary}</p>
                  </div>
                ))}
              </div>
            </div>

            {props.systemInfo && (
              <div className="border-t border-line-subtle pt-3 text-[10px] text-ink-muted font-mono">
                Fotos Cube v{props.systemInfo.version} · Electron {props.systemInfo.electronVersion} ·{' '}
                {props.systemInfo.platform}/{props.systemInfo.arch}
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

function TabBtn({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex-1 border-b-2 px-2 py-2.5 text-[11px] font-medium uppercase tracking-wide transition-colors ${
        active
          ? 'border-accent text-ink'
          : 'border-transparent text-ink-muted hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <div className="text-[10px] font-semibold uppercase tracking-wider text-ink-muted">{children}</div>;
}

function TagPill({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
        active
          ? 'border-accent-border bg-active text-ink'
          : 'border-line-subtle bg-subtle text-ink-muted hover:bg-hover hover:text-ink'
      }`}
    >
      {label}
    </button>
  );
}
