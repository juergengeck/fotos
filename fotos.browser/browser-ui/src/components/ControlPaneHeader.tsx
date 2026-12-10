import {CircleHelp, FolderOpen, PanelRightClose, Search, Share2} from 'lucide-react';

interface ControlPaneHeaderProps {
    folderName: string;
    identityReady: boolean;
    identityLabel?: string | null;
    backgroundStatus?: string | null;
    galleryShareCount?: number;
    onOpenSharing: () => void;
    onOpenShortcuts: () => void;
    onClose?: () => void;
}

export function ControlPaneHeader({
    folderName,
    identityReady,
    identityLabel,
    backgroundStatus,
    galleryShareCount = 0,
    onOpenSharing,
    onOpenShortcuts,
    onClose,
}: ControlPaneHeaderProps) {
    return (
        <div className="shrink-0 border-b border-line-subtle px-2 py-1.5">
            <div className="flex min-h-11 items-center gap-1">
                <FolderOpen className="ml-1 h-4 w-4 shrink-0 text-ink-muted" />
                <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-ink" title={folderName}>{folderName}</div>
                    <div className="truncate text-[12px] text-ink-muted" title={identityLabel ?? undefined}>
                        {identityReady ? 'Sync ready' : 'Local only'}
                    </div>
                </div>
                <button
                    type="button"
                    onClick={onOpenSharing}
                    className={`flex h-11 min-w-11 items-center justify-center rounded-lg px-2 hover:bg-hover ${galleryShareCount > 0 ? 'text-success' : 'text-ink-muted hover:text-ink'}`}
                    aria-label={galleryShareCount > 0 ? `Open sharing, gallery shared with ${galleryShareCount} ${galleryShareCount === 1 ? 'person' : 'people'}` : 'Open sharing'}
                >
                    <Share2 className="h-4 w-4" />
                    {galleryShareCount > 0 ? <span className="ml-1 text-xs tabular-nums">{galleryShareCount}</span> : null}
                </button>
                <button type="button" onClick={onOpenShortcuts} className="flex h-11 w-11 items-center justify-center rounded-lg text-ink-muted hover:bg-hover hover:text-ink" aria-label="Open keyboard shortcuts" title="Keyboard shortcuts (?)">
                    <CircleHelp className="h-4 w-4" />
                </button>
                {onClose ? (
                    <button type="button" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-lg text-ink-muted hover:bg-hover hover:text-ink" aria-label="Close control pane" title="Maximize gallery">
                        <PanelRightClose className="h-4 w-4" />
                    </button>
                ) : null}
            </div>
            {backgroundStatus ? <div role="status" aria-live="polite" className="truncate px-1 pb-1 text-[12px] text-ink-muted">{backgroundStatus}</div> : null}
        </div>
    );
}

interface BrowseControlsProps {
    mode: 'images' | 'clusters';
    query: string;
    resultCount: number;
    totalCount: number;
    onModeChange: (mode: 'images' | 'clusters') => void;
    onQueryChange: (query: string) => void;
}

export function BrowseControls({
    mode,
    query,
    resultCount,
    totalCount,
    onModeChange,
    onQueryChange,
}: BrowseControlsProps) {
    const searchScope = mode === 'images' ? 'Photos' : 'People';
    return (
        <div className="space-y-2">
            <div className="grid min-h-11 grid-cols-2 rounded-lg border border-line-subtle bg-subtle p-1" aria-label="Primary view">
                <button type="button" aria-pressed={mode === 'images'} onClick={() => onModeChange('images')} className={`min-h-9 rounded-md px-3 text-xs font-medium transition-colors ${mode === 'images' ? 'bg-card text-ink shadow-sm' : 'text-ink-muted hover:text-ink'}`}>Photos</button>
                <button type="button" aria-pressed={mode === 'clusters'} onClick={() => onModeChange('clusters')} className={`min-h-9 rounded-md px-3 text-xs font-medium transition-colors ${mode === 'clusters' ? 'bg-card text-ink shadow-sm' : 'text-ink-muted hover:text-ink'}`}>People</button>
            </div>
            <label className="flex min-h-11 items-center gap-2 rounded-lg border border-line bg-field px-3 focus-within:border-accent">
                <Search className="h-4 w-4 shrink-0 text-ink-muted" />
                <input
                    type="search"
                    value={query}
                    onChange={event => onQueryChange(event.target.value)}
                    placeholder={`Search ${searchScope.toLowerCase()}…`}
                    aria-label={`Search ${searchScope.toLowerCase()}`}
                    className="min-w-0 flex-1 bg-transparent py-2 text-sm text-ink outline-none placeholder:text-ink-muted"
                />
                <span className="whitespace-nowrap text-[12px] tabular-nums text-ink-muted" aria-live="polite">{resultCount}/{totalCount}</span>
            </label>
        </div>
    );
}
