import { useMemo } from 'react';
import { ChevronRight, Folder, FolderOpen, Play, Sparkles } from 'lucide-react';
import { PhotoGrid, useFotosGalleryState } from '@refinio/fotos.ui';
import { Lightbox } from './components/Lightbox';
import { Sidebar } from './components/Sidebar';
import { useDesktopLibrary } from './hooks/useDesktopLibrary';

export function App() {
  const lib = useDesktopLibrary();

  const gallery = useFotosGalleryState({
    source: {
      entries: lib.entries,
      loading: lib.loading,
      folderName: lib.folderName,
      rescan: lib.rescan,
    },
    deletePhoto: (hash) => {
      void lib.deletePhoto(hash);
    },
  });

  const breadcrumbs = useMemo(() => {
    const items: Array<{ label: string; path: string }> = [
      { label: lib.folderName ?? 'Library', path: '' },
    ];
    if (!lib.currentFolder) return items;
    const segments = lib.currentFolder.split('/').filter(Boolean);
    for (let i = 0; i < segments.length; i += 1) {
      items.push({
        label: segments[i],
        path: segments.slice(0, i + 1).join('/'),
      });
    }
    return items;
  }, [lib.folderName, lib.currentFolder]);

  const isMac = window.fotosAPI.platform === 'darwin';

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-canvas text-ink">
      {/* Desktop titlebar / header */}
      <header
        className={`app-drag-region flex h-12 shrink-0 items-center justify-between border-b border-line-subtle bg-panel pr-4 ${
          isMac ? 'pl-20' : 'pl-4'
        }`}
      >
        <div className="app-no-drag flex min-w-0 items-center gap-2">
          <span className="text-sm font-semibold tracking-tight text-ink">Fotos</span>
          {lib.isOpen && (
            <nav aria-label="Folder breadcrumbs" className="flex min-w-0 items-center gap-1 text-xs text-ink-muted">
              {breadcrumbs.map((crumb, idx) => (
                <span key={crumb.path} className="inline-flex min-w-0 items-center gap-1">
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-50" />
                  {idx < breadcrumbs.length - 1 ? (
                    <button
                      type="button"
                      onClick={() => lib.navigateToFolder(crumb.path)}
                      className="truncate rounded px-1.5 py-0.5 text-accent hover:bg-hover"
                    >
                      {crumb.label}
                    </button>
                  ) : (
                    <span className="truncate font-medium text-ink">{crumb.label}</span>
                  )}
                </span>
              ))}
            </nav>
          )}
        </div>

        <div className="app-no-drag flex items-center gap-2">
          {lib.progress && (
            <div className="flex items-center gap-2 rounded-full border border-line-subtle bg-subtle px-2.5 py-1 text-[11px] text-ink-muted">
              <Sparkles className="h-3 w-3 animate-pulse text-accent" />
              <span className="tabular-nums">
                Indexing {lib.progress.current}/{lib.progress.total}
              </span>
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              void lib.openFolder();
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-line bg-subtle px-2.5 py-1 text-xs font-medium text-ink hover:bg-hover"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            Open Folder
          </button>

          <span
            title={lib.coreStatus?.ownerId ? `ONE Owner: ${lib.coreStatus.ownerId}` : 'ONE.core status'}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] ${
              lib.coreStatus?.initialized
                ? 'border-line-subtle bg-subtle text-success'
                : 'border-line-subtle bg-subtle text-ink-muted'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                lib.coreStatus?.initialized ? 'bg-success' : 'bg-ink-muted'
              }`}
            />
            ONE
          </span>
        </div>
      </header>

      {lib.errorMessage && (
        <div className="flex items-center justify-between border-b border-danger-border bg-danger-soft px-4 py-2 text-xs text-danger">
          <span>{lib.errorMessage}</span>
          <button type="button" onClick={lib.clearError} className="underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Main workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main className="flex min-w-0 flex-1 flex-col overflow-y-auto">
          {!lib.isOpen ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <div className="max-w-md space-y-5">
                <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-card shadow-card">
                  <FolderOpen className="h-7 w-7 text-accent" />
                </div>
                <div className="space-y-1.5">
                  <h1 className="text-xl font-semibold tracking-tight text-ink">Open your photo folder</h1>
                  <p className="text-sm leading-relaxed text-ink-muted">
                    Fotos Cube indexes photos directly on disk with portable <code className="font-mono">one/index.html</code>{' '}
                    metadata, local Node.js ONE.core storage, and LAN byte-range streaming. Your photos never leave this device.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void lib.openFolder();
                  }}
                  className="inline-flex items-center gap-2 rounded-lg bg-accent px-5 py-2.5 text-sm font-medium text-ink-on-accent hover:bg-accent-hover"
                >
                  <FolderOpen className="h-4 w-4" />
                  Choose Photo Folder…
                </button>
              </div>
            </div>
          ) : (
            <div className="flex-1 p-4 space-y-4">
              {/* Subfolder cards */}
              {lib.folderChildren.length > 0 && (
                <section aria-label="Folders" className="grid grid-cols-[repeat(auto-fill,minmax(190px,1fr))] gap-3">
                  {lib.folderChildren.map((child) => (
                    <button
                      key={child.path}
                      type="button"
                      onClick={() => lib.navigateToFolder(child.path)}
                      className="flex flex-col gap-1.5 rounded-xl border border-line-subtle bg-card p-3.5 text-left transition-colors hover:border-accent-border hover:bg-hover"
                    >
                      <div className="flex items-center gap-2">
                        <Folder className="h-4 w-4 shrink-0 text-accent" />
                        <span className="truncate text-sm font-medium text-ink">{child.name}</span>
                      </div>
                      <div className="text-xs text-ink-muted tabular-nums">
                        {child.photoCount} {child.photoCount === 1 ? 'item' : 'items'}
                        {child.dateRangeStart ? ` · ${child.dateRangeStart.slice(0, 7)}` : ''}
                      </div>
                    </button>
                  ))}
                </section>
              )}

              {/* Unindexed hint banner */}
              {lib.entries.length > 0 &&
                lib.entries.every((entry) => !entry.thumb) &&
                lib.ingestStatus?.state !== 'running' && (
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-line-subtle bg-card px-3.5 py-2.5 text-xs">
                    <span className="text-ink-muted">
                      This folder has not been indexed yet. Run indexing to extract EXIF metadata and generate fast thumbnails.
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void lib.startIngest();
                      }}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-ink-on-accent hover:bg-accent-hover"
                    >
                      <Play className="h-3 w-3" />
                      Index Now
                    </button>
                  </div>
                )}

              <PhotoGrid
                dayGroups={gallery.dayGroups}
                photos={gallery.photos}
                thumbScale={lib.settings.display.thumbScale}
                onPhotoClick={(idx) => gallery.setSelectedIndex(idx)}
                loading={lib.loading}
                getCachedThumbUrl={lib.getCachedThumbUrl}
                getThumbUrl={lib.getThumbUrl}
                loadingLabel="Reading photo library…"
                emptyTitle="No photos in this folder"
                emptyHint="Open a subfolder above or choose another photo directory."
              />
            </div>
          )}
        </main>

        <Sidebar
          tags={gallery.tags}
          activeTag={gallery.activeTag}
          onTagClick={gallery.setActiveTag}
          searchQuery={gallery.searchQuery}
          onSearchChange={gallery.setSearchQuery}
          photoCount={gallery.photos.length}
          totalCount={gallery.totalCount}
          libraries={lib.libraries}
          activeLibraryPath={lib.activeLibraryPath}
          ingestStatus={lib.ingestStatus}
          coreStatus={lib.coreStatus}
          lanPeers={lib.lanPeers}
          systemInfo={lib.systemInfo}
          settings={lib.settings}
          appearance={lib.appearance}
          lanStreamingEnabled={lib.lanStreamingEnabled}
          onOpenFolder={() => {
            void lib.openFolder();
          }}
          onSelectLibrary={(p) => {
            void lib.selectLibrary(p);
          }}
          onRemoveLibrary={(p) => {
            void lib.removeLibrary(p);
          }}
          onStartIngest={() => {
            void lib.startIngest();
          }}
          onPauseIngest={() => {
            void lib.pauseIngest();
          }}
          onResumeIngest={() => {
            void lib.resumeIngest();
          }}
          onRescan={() => {
            void lib.rescan();
          }}
          onUpdateStorage={lib.updateStorage}
          onUpdateDisplay={lib.updateDisplay}
          onUpdateDeviceName={lib.updateDeviceName}
          onUpdateSkin={lib.updateSkin}
          onUpdateColorMode={lib.updateColorMode}
          onUpdateLanStreaming={lib.updateLanStreaming}
        />
      </div>

      {gallery.selectedIndex !== null && gallery.photos[gallery.selectedIndex] && (
        <Lightbox
          photos={gallery.photos}
          index={gallery.selectedIndex}
          onIndexChange={(idx) => gallery.setSelectedIndex(idx)}
          onClose={() => gallery.setSelectedIndex(null)}
          onDelete={(hash) => {
            void lib.deletePhoto(hash);
            gallery.setSelectedIndex(null);
          }}
          onUpdateMetadata={lib.updatePhotoMetadata}
          onRevealInFileManager={(rel) => {
            void lib.revealInFileManager(rel);
          }}
          getFileUrl={lib.getFileUrl}
        />
      )}
    </div>
  );
}
