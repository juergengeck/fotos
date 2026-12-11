import {memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import {GalleryTileImage} from '@refinio/gallery.ui';
import type {DayGroup} from '../lib/gallery.js';
import {summarizeNamedFaces} from '../lib/faceLabels.js';
import {resolveProgressDisplay, type ProgressState} from '../lib/progress.js';
import {fitSparsePhotoSize, photoGridGeometry, photoGridWindow, PHOTO_GRID_HEADER_HEIGHT} from '../lib/photoGridLayout.js';
import {getFaceCount, type PhotoEntry} from '../types/fotos.js';

export interface PhotoGridProps<TPhoto extends PhotoEntry = PhotoEntry> {
    dayGroups: Array<DayGroup<TPhoto>>;
    photos: TPhoto[];
    thumbScale: number;
    /** Face indices to outline in each photo, from the active face/person selection. */
    getHighlightedFaceIndices?: (photo: TPhoto) => readonly number[];
    onPhotoClick: (index: number) => void;
    /**
     * @deprecated Selection is now implicit. Kept for backward compatibility;
     * the grid no longer requires a mode to be toggled before selecting.
     */
    selectionMode?: boolean;
    /** True whenever at least one photo is selected. Drives the implicit selecting state. */
    selectionActive?: boolean;
    selectedPhotoHashes?: ReadonlySet<string>;
    onPhotoToggleSelection?: (photo: TPhoto, index: number, options?: {range?: boolean}) => void;
    /** Clear the current selection (wired to Escape while a selection is active). */
    onClearSelection?: () => void;
    loading?: boolean;
    /** Optional synchronous lookup into the in-memory thumbnail Map so cached tiles paint on frame 1. */
    getCachedThumbUrl?: (entry: TPhoto) => string | null;
    getThumbUrl: (entry: TPhoto, signal?: AbortSignal) => Promise<string | null>;
    /** True while the user is actively dragging the timeline scrubber; defers cold thumbnail I/O. */
    scrubbing?: boolean;
    mobile?: boolean;
    /** Browser/platform adapter supplies timed-media classification and playback. */
    canPlayInline?: (photo: TPhoto) => boolean;
    renderInlinePlayer?: (photo: TPhoto, onStop: () => void) => ReactNode;
    analysisProgress?: ProgressState | null;
    loadingLabel?: ReactNode;
    emptyTitle?: ReactNode;
    emptyHint?: ReactNode;
    onPhotoContextMenu?: (photo: TPhoto, index: number, event: React.MouseEvent | React.TouchEvent | KeyboardEvent) => void;
}

const EMPTY_FACE_INDICES: readonly number[] = [];

/** Generate a deterministic color from a hash string. */
function hashColor(hash: string): string {
    let h = 0;
    for (let i = 0; i < hash.length; i++) {
        h = (h * 31 + hash.charCodeAt(i)) & 0xffffff;
    }

    return `hsl(${h % 360}, 25%, 20%)`;
}

/** Format YYYY-MM-DD as readable date. */
function formatDate(date: string): string {
    const day = new Date(date + 'T00:00:00');
    const now = new Date();
    const diff = Math.floor((now.getTime() - day.getTime()) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    return day.toLocaleDateString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: day.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
    });
}

export function PhotoGrid<TPhoto extends PhotoEntry = PhotoEntry>({
    dayGroups,
    photos,
    thumbScale,
    getHighlightedFaceIndices,
    onPhotoClick,
    selectionActive = false,
    selectedPhotoHashes,
    onPhotoToggleSelection,
    onClearSelection,
    loading,
    getCachedThumbUrl,
    getThumbUrl,
    scrubbing = false,
    analysisProgress,
    canPlayInline,
    renderInlinePlayer,
    loadingLabel = 'Scanning gallery...',
    emptyTitle = 'No photos found',
    emptyHint = (
        <>
            Run <code className="px-1 py-0.5 bg-subtle rounded font-mono">fotos ingest</code> on your folder first
        </>
    ),
    onPhotoContextMenu,
}: PhotoGridProps<TPhoto>) {
    const [cursor, setCursor] = useState(-1);
    const [playingHash, setPlayingHash] = useState<string | null>(null);
    const stopPlayback = useCallback(() => setPlayingHash(null), []);
    useEffect(() => {
        if (selectionActive || !photos.some(photo => photo.hash === playingHash)) stopPlayback();
    }, [photos, playingHash, selectionActive, stopPlayback]);
    const gridRef = useRef<HTMLDivElement>(null);
    const [availableSize, setAvailableSize] = useState({width: 0, height: 0});
    const [viewportRange, setViewportRange] = useState({top: 0, height: 0});
    const pendingFocusRef = useRef<number | null>(null);
    const virtual = photos.length > 100;
    const geometry = photoGridGeometry(availableSize.width, thumbScale);
    const rowStepRef = useRef(1);
    rowStepRef.current = Math.max(32, Math.floor(geometry.rowHeight / 2));
    const groupOffsets = useMemo(() => {
        let top = 0;
        return dayGroups.map(group => {
            const offset = top;
            top += PHOTO_GRID_HEADER_HEIGHT + Math.ceil(group.photos.length / geometry.columns) * geometry.rowHeight;
            return offset;
        });
    }, [dayGroups, geometry.columns, geometry.rowHeight]);
    useEffect(() => {
        if (pendingFocusRef.current === null) return;
        const card = gridRef.current?.querySelector<HTMLElement>(`[data-photo-index="${pendingFocusRef.current}"]`);
        if (card) {card.focus({preventScroll: true}); pendingFocusRef.current = null;}
    });
    const sparse = photos.length > 0 && photos.length <= 8;

    useEffect(() => {
        const grid = gridRef.current;
        const viewport = grid?.parentElement;
        if (!grid || !viewport) return;
        let gridTop = 0;
        let progressHeight = 0;
        let lastQuantizedTop = Number.NaN;
        let lastViewportHeight = Number.NaN;

        const measureLayout = () => {
            // Compute container offsets only on layout/resize, never on every scroll frame.
            gridTop = grid.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
            progressHeight = grid.querySelector('[data-photo-progress]')?.getBoundingClientRect().height ?? 0;
            const nextWidth = grid.clientWidth;
            const nextHeight = Math.max(0, viewport.clientHeight - gridTop);
            setAvailableSize(prev => (prev.width === nextWidth && prev.height === nextHeight
                ? prev
                : {width: nextWidth, height: nextHeight}));
            syncScroll(true);
        };

        const syncScroll = (force = false) => {
            if (!virtual) return;
            const rawTop = viewport.scrollTop - gridTop - progressHeight;
            const height = viewport.clientHeight;
            const step = rowStepRef.current;
            const quantizedTop = force ? rawTop : Math.floor(rawTop / step) * step;
            if (!force && quantizedTop === lastQuantizedTop && height === lastViewportHeight) return;
            lastQuantizedTop = quantizedTop;
            lastViewportHeight = height;
            setViewportRange(prev => (prev.top === rawTop && prev.height === height
                ? prev
                : {top: rawTop, height}));
        };

        let frame = 0;
        const onScroll = () => {
            if (!virtual || frame) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                syncScroll(false);
            });
        };
        viewport.addEventListener('scroll', onScroll, {passive: true});
        const observer = new ResizeObserver(measureLayout);
        observer.observe(viewport);
        observer.observe(grid);
        measureLayout();
        return () => {
            observer.disconnect();
            viewport.removeEventListener('scroll', onScroll);
            cancelAnimationFrame(frame);
        };
    }, [loading, photos.length === 0, thumbScale, analysisProgress != null, virtual]);

    // Compute how many columns the grid has from the first visible grid element
    const getColumnCount = useCallback(() => {
        const grid = gridRef.current?.querySelector('[data-photo-grid]') as HTMLElement | null;
        if (!grid) return 1;
        return getComputedStyle(grid).gridTemplateColumns.split(' ').length;
    }, []);

    // Keyboard navigation
    useEffect(() => {
        const handler = (e: KeyboardEvent) => {
            if (e.target instanceof Element && e.target.closest('input, textarea, select, video, [data-media-controls], button:not([data-photo-index])')) return;
            const total = photos.length;
            if (total === 0) return;

            let next = cursor;
            switch (e.key) {
                case 'ArrowRight':
                    next = cursor < 0 ? 0 : Math.min(cursor + 1, total - 1);
                    break;
                case 'ArrowLeft':
                    next = cursor < 0 ? 0 : Math.max(cursor - 1, 0);
                    break;
                case 'ArrowDown': {
                    const cols = getColumnCount();
                    next = cursor < 0 ? 0 : Math.min(cursor + cols, total - 1);
                    break;
                }
                case 'ArrowUp': {
                    const cols = getColumnCount();
                    next = cursor < 0 ? 0 : Math.max(cursor - cols, 0);
                    break;
                }
                case 'Enter':
                    if (cursor >= 0) {
                        e.preventDefault();
                        // Implicit selecting state: once anything is selected, Enter
                        // toggles (mirrors click). Otherwise Enter opens the photo.
                        if (selectionActive && onPhotoToggleSelection) {
                            const photo = photos[cursor];
                            if (photo) {
                                onPhotoToggleSelection(photo, cursor);
                            }
                        } else {
                            stopPlayback();
                            onPhotoClick(cursor);
                        }
                    }
                    return;
                case 'x':
                case 'X':
                case ' ':
                    // Toggle selection of the focused photo without entering a mode.
                    if (cursor >= 0 && onPhotoToggleSelection) {
                        e.preventDefault();
                        const photo = photos[cursor];
                        if (photo) {
                            onPhotoToggleSelection(photo, cursor);
                        }
                    }
                    return;
                case 'ContextMenu':
                case 'F10':
                    if (
                        cursor >= 0
                        && onPhotoContextMenu
                        && (e.key === 'ContextMenu' || e.shiftKey)
                    ) {
                        e.preventDefault();
                        const photo = photos[cursor];
                        if (photo) onPhotoContextMenu(photo, cursor, e);
                    }
                    return;
                case 'Escape':
                    if (selectionActive && onClearSelection) {
                        e.preventDefault();
                        onClearSelection();
                    }
                    return;
                default:
                    return;
            }

            e.preventDefault();
            setCursor(next);

            // Scroll focused card into view
            const card = gridRef.current?.querySelector<HTMLElement>(`[data-photo-index="${next}"]`);
            if (card) {
                card.focus();
                card.scrollIntoView({block: 'nearest', behavior: 'smooth'});
            } else if (virtual && gridRef.current?.parentElement) {
                let index = next;
                const groupIndex = dayGroups.findIndex(group => {
                    if (index < group.photos.length) return true;
                    index -= group.photos.length;
                    return false;
                });
                if (groupIndex >= 0) {
                    const grid = gridRef.current;
                    const viewport = grid.parentElement!;
                    const gridTop = grid.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
                    const progressHeight = grid.querySelector('[data-photo-progress]')?.getBoundingClientRect().height ?? 0;
                    const top = groupOffsets[groupIndex] + PHOTO_GRID_HEADER_HEIGHT + Math.floor(index / geometry.columns) * geometry.rowHeight;
                    pendingFocusRef.current = next;
                    viewport.scrollTop = gridTop + progressHeight + top;
                    setViewportRange({top, height: viewport.clientHeight});
                }
            }
        };

        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, [cursor, photos, getColumnCount, onPhotoClick, onPhotoToggleSelection, onClearSelection, onPhotoContextMenu, selectionActive, stopPlayback, virtual, dayGroups, groupOffsets, geometry.columns, geometry.rowHeight]);

    // Reset cursor when photos change
    useEffect(() => { setCursor(-1); }, [photos]);

    const handleOpenIndex = useCallback((flatIndex: number) => {
        stopPlayback();
        onPhotoClick(flatIndex);
    }, [onPhotoClick, stopPlayback]);

    const handlePlayHash = useCallback((hash: string) => {
        setPlayingHash(hash);
    }, []);

    if (loading) {
        return (
            <div className="p-1">
                <div className="sticky top-0 z-10 px-3 py-1.5 bg-canvas/95">
                    <span className="text-xs text-ink-muted font-medium">{loadingLabel}</span>
                </div>
                <div className="grid gap-1 px-1 pb-1" style={{gridTemplateColumns: `repeat(auto-fill, minmax(${thumbScale}px, 1fr))`}}>
                    {Array.from({length: 12}, (_, i) => (
                        <div key={i} className="aspect-square skeleton rounded" />
                    ))}
                </div>
            </div>
        );
    }

    if (photos.length === 0) {
        return (
            <div className="flex items-center justify-center h-full text-ink-muted">
                <div className="text-center">
                    <p className="font-display text-lg font-medium text-ink mb-2">{emptyTitle}</p>
                    <p className="text-sm">{emptyHint}</p>
                </div>
            </div>
        );
    }

    const fittedSize = sparse ? fitSparsePhotoSize(
        dayGroups.map(group => group.photos.length), availableSize.width, availableSize.height, thumbScale,
    ) : thumbScale;
    const colStyle = sparse
        ? `repeat(auto-fit, minmax(0, ${fittedSize}px))`
        : `repeat(auto-fill, minmax(min(100%, ${thumbScale}px), 1fr))`;
    const progressDisplay = analysisProgress ? resolveProgressDisplay(analysisProgress) : null;
    const lockedRowHeight = virtual ? Math.max(1, geometry.rowHeight - 4) : undefined;
    let flatIndex = 0;

    return (
        <div ref={gridRef}>
            {analysisProgress && (
                <div
                    data-photo-progress
                    className="sticky top-0 z-20 flex items-center gap-2 border-b border-line-subtle bg-canvas/95 px-3 py-2"
                    role="status"
                    aria-live="polite"
                >
                    <div
                        className="h-1.5 flex-1 overflow-hidden rounded-full bg-subtle"
                        role="progressbar"
                        aria-label={progressDisplay?.label}
                        aria-valuemin={progressDisplay?.measured ? 0 : undefined}
                        aria-valuemax={progressDisplay?.measured ? 100 : undefined}
                        aria-valuenow={progressDisplay?.percent ?? undefined}
                    >
                        <div
                            className={`${progressDisplay?.measured ? '' : 'fotos-progress-indeterminate w-[35%]'} h-full rounded-full bg-accent transition-all duration-500`}
                            style={progressDisplay?.measured ? {width: `${progressDisplay.percent}%`} : undefined}
                        />
                    </div>
                    <span className="whitespace-nowrap text-xs text-ink-secondary">
                        {progressDisplay?.label}{progressDisplay?.countLabel ? ` ${progressDisplay.countLabel}` : ''}
                    </span>
                    {(analysisProgress?.statusLabel || analysisProgress?.fileName) && (
                        <span className="max-w-[24ch] truncate text-xs text-ink-muted">
                            {analysisProgress?.statusLabel ?? analysisProgress?.fileName}
                        </span>
                    )}
                </div>
            )}
            {dayGroups.map((group, groupIndex) => {
                const startIndex = flatIndex;
                flatIndex += group.photos.length;
                const window = virtual
                    ? photoGridWindow(group.photos.length, geometry.columns, geometry.rowHeight,
                        viewportRange.top - groupOffsets[groupIndex] - PHOTO_GRID_HEADER_HEIGHT, viewportRange.height)
                    : {start: 0, end: group.photos.length, before: 0, after: 0, height: 0};
                return (
                    <section key={group.date} data-date={group.date}>
                        <div className="sticky top-0 z-10 px-3 py-1.5 bg-canvas/95" style={virtual ? {height: PHOTO_GRID_HEADER_HEIGHT, boxSizing: 'border-box'} : undefined}>
                            <span className="font-display text-xs text-ink-secondary font-semibold">{formatDate(group.date)}</span>
                            <span className="text-xs text-ink-muted ml-2 tabular-nums">{group.photos.length}</span>
                        </div>
                        <div
                            className="grid gap-1 px-1 pb-1"
                            data-photo-grid
                            style={{
                                gridTemplateColumns: colStyle,
                                ...(virtual ? {
                                    gridAutoRows: `${lockedRowHeight}px`,
                                    paddingTop: window.before,
                                    paddingBottom: window.after + (window.end > window.start ? 4 : 0),
                                    minHeight: window.height,
                                    boxSizing: 'border-box',
                                } : {}),
                            }}
                        >
                            {group.photos.slice(window.start, window.end).map((photo, index) => {
                                const fi = startIndex + window.start + index;
                                const highlighted = getHighlightedFaceIndices?.(photo);
                                return (
                                    <PhotoCard
                                        key={photo.hash}
                                        photo={photo}
                                        virtual={virtual}
                                        contain={sparse}
                                        highlightedFaceIndices={highlighted && highlighted.length > 0 ? highlighted : EMPTY_FACE_INDICES}
                                        flatIndex={fi}
                                        focused={fi === cursor}
                                        selected={selectedPhotoHashes?.has(photo.hash) === true}
                                        selectionActive={selectionActive}
                                        onOpenIndex={handleOpenIndex}
                                        playable={Boolean(renderInlinePlayer && canPlayInline?.(photo))}
                                        playing={playingHash === photo.hash && !selectionActive}
                                        onPlayHash={handlePlayHash}
                                        onStop={stopPlayback}
                                        renderInlinePlayer={renderInlinePlayer}
                                        onPhotoToggleSelection={onPhotoToggleSelection}
                                        onPhotoContextMenu={onPhotoContextMenu}
                                        getCachedThumbUrl={getCachedThumbUrl}
                                        getThumbUrl={getThumbUrl}
                                        scrubbing={scrubbing}
                                    />
                                );
                            })}
                        </div>
                    </section>
                );
            })}
        </div>
    );
}

interface PhotoCardProps<TPhoto extends PhotoEntry = PhotoEntry> {
    photo: TPhoto;
    virtual: boolean;
    flatIndex: number;
    contain: boolean;
    playable: boolean;
    playing: boolean;
    onPlayHash: (hash: string) => void;
    onStop: () => void;
    renderInlinePlayer?: PhotoGridProps<TPhoto>['renderInlinePlayer'];
    highlightedFaceIndices: readonly number[];
    focused: boolean;
    selected: boolean;
    selectionActive: boolean;
    onOpenIndex: (index: number) => void;
    onPhotoToggleSelection?: PhotoGridProps<TPhoto>['onPhotoToggleSelection'];
    onPhotoContextMenu?: PhotoGridProps<TPhoto>['onPhotoContextMenu'];
    getCachedThumbUrl?: (entry: TPhoto) => string | null;
    getThumbUrl: (entry: TPhoto, signal?: AbortSignal) => Promise<string | null>;
    scrubbing: boolean;
}

const PhotoCard = memo(function PhotoCard<TPhoto extends PhotoEntry = PhotoEntry>({
    photo,
    virtual,
    flatIndex,
    contain,
    highlightedFaceIndices,
    focused,
    selected,
    selectionActive,
    onOpenIndex,
    onPhotoToggleSelection,
    onPhotoContextMenu,
    getCachedThumbUrl,
    getThumbUrl,
    scrubbing,
    playable,
    playing,
    onPlayHash,
    onStop,
    renderInlinePlayer,
}: PhotoCardProps<TPhoto>) {
    const cardRef = useRef<HTMLDivElement>(null);
    const playingRef = useRef(playing);
    playingRef.current = playing;
    useEffect(() => () => {if (playingRef.current) onStop();}, [onStop]);
    useEffect(() => {
        if (!playing || typeof IntersectionObserver === 'undefined') return;
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => !entry.isIntersecting)) onStop();
        });
        if (cardRef.current) observer.observe(cardRef.current);
        return () => observer.disconnect();
    }, [playing, onStop]);

    const cachedThumbSrc = getCachedThumbUrl?.(photo) ?? null;
    const [asyncThumb, setAsyncThumb] = useState<{photo: TPhoto; url: string | null} | null>(null);
    const resolvedThumbSrc = cachedThumbSrc ?? (asyncThumb?.photo === photo ? asyncThumb.url : null);
    const isSyncCacheHit = cachedThumbSrc !== null;
    const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
    const [imageSize, setImageSize] = useState<{width: number; height: number} | null>(null);
    const loaded = resolvedThumbSrc !== null && loadedSrc === resolvedThumbSrc;
    const showFaces = highlightedFaceIndices.length > 0;
    const useContain = contain || showFaces;
    const faceWidth = photo.exif?.width || imageSize?.width;
    const faceHeight = photo.exif?.height || imageSize?.height;
    const faceCount = getFaceCount(photo.faces);
    const namedFaces = summarizeNamedFaces(photo.faces);

    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const hasLongPressed = useRef(false);

    const handleTouchStart = useCallback((e: React.TouchEvent) => {
        hasLongPressed.current = false;
        timerRef.current = setTimeout(() => {
            hasLongPressed.current = true;
            onPhotoContextMenu?.(photo, flatIndex, e);
        }, 600);
    }, [onPhotoContextMenu, photo, flatIndex]);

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

    useEffect(() => {
        // Cached hit from the thumbnail Map already rendered synchronously on frame 1.
        if (cachedThumbSrc !== null) return;
        // Defer cold disk/decode work while the user is actively dragging the scrubber.
        if (scrubbing) return;
        let cancelled = false;
        const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
        void getThumbUrl(photo, controller?.signal).then(url => {
            if (!cancelled) setAsyncThumb({photo, url});
        }).catch(() => {
            if (!cancelled) setAsyncThumb({photo, url: null});
        });
        return () => {
            cancelled = true;
            controller?.abort();
        };
    }, [photo, getThumbUrl, cachedThumbSrc, scrubbing]);

    const handleLoadDimensions = useCallback((width: number, height: number) => {
        setLoadedSrc(resolvedThumbSrc);
        if (width > 0 && height > 0) {
            setImageSize({width, height});
        }
    }, [resolvedThumbSrc]);

    const handleCardClick = useCallback((e: React.MouseEvent) => {
        // Browse is the default. Selection is implicit: once anything is selected
        // (selectionActive) or the user holds a modifier, a plain click toggles
        // selection instead of opening — no "manage mode" to switch into.
        if (onPhotoToggleSelection && (selectionActive || e.metaKey || e.ctrlKey || e.shiftKey)) {
            e.preventDefault();
            onPhotoToggleSelection(photo, flatIndex, {range: e.shiftKey});
            return;
        }

        onOpenIndex(flatIndex);
    }, [onPhotoToggleSelection, selectionActive, photo, flatIndex, onOpenIndex]);

    const handleCheckboxClick = useCallback((e: React.MouseEvent) => {
        // The checkbox always selects, regardless of state, and never opens.
        e.preventDefault();
        e.stopPropagation();
        onPhotoToggleSelection?.(photo, flatIndex);
    }, [onPhotoToggleSelection, photo, flatIndex]);

    const handleContextMenu = useCallback((e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        onPhotoContextMenu?.(photo, flatIndex, e);
    }, [onPhotoContextMenu, photo, flatIndex]);

    const handlePlay = useCallback(() => onPlayHash(photo.hash), [onPlayHash, photo.hash]);
    const handleOpen = useCallback(() => onOpenIndex(flatIndex), [onOpenIndex, flatIndex]);

    return (
        <div
            ref={cardRef}
            className={`group relative aspect-square overflow-hidden cursor-pointer touch-manipulation ${
                focused ? 'ring-2 ring-accent ring-offset-1 ring-offset-canvas' : ''
            } ${
                selected ? 'ring-2 ring-selected ring-inset' : ''
            }`}
            style={{background: hashColor(photo.hash)}}
        >
            <button
                type="button"
                onClick={handleCardClick}
                onTouchStart={handleTouchStart}
                onTouchMove={handleTouchMove}
                onTouchEnd={handleTouchEnd}
                onContextMenu={handleContextMenu}
                data-photo-index={flatIndex}
                aria-label={selectionActive ? `${selected ? 'Deselect' : 'Select'} ${photo.name}` : `Open ${photo.name}`}
                title={playable ? `Open viewer: ${photo.name}` : undefined}
                className="absolute inset-0 z-10 appearance-none border-0 bg-transparent p-0 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            />
            {resolvedThumbSrc && (
                <GalleryTileImage
                    src={resolvedThumbSrc}
                    alt={photo.name}
                    objectFit={useContain ? 'contain' : 'cover'}
                    lazy={!virtual}
                    instant={isSyncCacheHit}
                    onLoadDimensions={handleLoadDimensions}
                    className={`w-full h-full ${useContain ? 'object-contain' : 'object-cover'}`}
                />
            )}

            {playing && renderInlinePlayer && (
                <div className="absolute inset-0 z-20 bg-black" data-inline-playback>
                    {renderInlinePlayer(photo, onStop)}
                </div>
            )}
            {playable && !selectionActive && (
                <div className="absolute right-1 top-1 z-30 flex gap-1" data-media-controls>
                    <button type="button" aria-label={`${playing ? 'Stop' : 'Play'} ${photo.name}`}
                        onClick={playing ? onStop : handlePlay}
                        className="min-h-11 min-w-11 rounded bg-black/80 px-2 py-1 text-xs text-white focus-visible:ring-2 focus-visible:ring-white">
                        {playing ? 'Stop' : 'Play'}
                    </button>
                    <button type="button" aria-label={`Open viewer: ${photo.name}`} onClick={handleOpen}
                        className="min-h-11 min-w-11 rounded bg-black/80 px-2 py-1 text-xs text-white focus-visible:ring-2 focus-visible:ring-white">
                        Open viewer
                    </button>
                </div>
            )}

            {loaded && showFaces && faceWidth && faceHeight && (
                <svg
                    className="pointer-events-none absolute inset-0 h-full w-full"
                    viewBox={`0 0 ${faceWidth} ${faceHeight}`}
                    preserveAspectRatio="xMidYMid meet"
                    role="img"
                    aria-label="Selected faces"
                >
                    {highlightedFaceIndices.map(index => {
                        const box = photo.faces?.bboxes[index];
                        if (!box || !box.every(Number.isFinite)) return null;
                        const [x1, y1, x2, y2] = box;
                        if (x2 <= x1 || y2 <= y1) return null;
                        return (
                            <rect key={index} data-face-index={index}
                                x={x1} y={y1} width={x2 - x1} height={y2 - y1}
                                fill="none" stroke="var(--accent)" strokeWidth="3" vectorEffect="non-scaling-stroke"
                            />
                        );
                    })}
                </svg>
            )}

            {onPhotoToggleSelection && (
                <button
                    type="button"
                    aria-pressed={selected}
                    aria-label={selected ? 'Deselect photo' : 'Select photo'}
                    onClick={handleCheckboxClick}
                    className={`absolute left-0 top-0 z-30 flex h-11 w-11 items-center justify-center rounded-md transition-opacity ${
                        selected || selectionActive
                            ? 'opacity-100'
                            : 'opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-70'
                    }`}
                >
                    <span className={`flex h-6 w-6 items-center justify-center rounded-full border text-xs font-semibold shadow-[0_6px_18px_rgba(0,0,0,0.28)] ${
                        selected
                            ? 'border-sky-200/80 bg-sky-600 text-white'
                            : 'border-white/30 bg-black/55 text-white/70 hover:border-white/60'
                    }`} aria-hidden="true">
                        {selected ? '✓' : ''}
                    </span>
                </button>
            )}

            {photo.faces === undefined && (
                <div className="absolute top-1.5 left-1.5 w-2 h-2 rounded-full bg-white/20" />
            )}

            {faceCount > 0 && !namedFaces && (
                <div className="absolute top-1.5 right-1.5 rounded-full border border-white/15 bg-accent/95 px-2 py-0.5 text-xs font-medium text-ink-on-accent shadow-md">
                    {faceCount} {faceCount === 1 ? 'face' : 'faces'}
                </div>
            )}

            {namedFaces && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 px-2 pb-1.5 pt-6 bg-gradient-to-t from-black/70 via-black/20 to-transparent">
                    <p
                        className="truncate text-xs font-medium tracking-[0.01em] text-white/70 drop-shadow-[0_1px_2px_rgba(0,0,0,0.8)]"
                        title={namedFaces.fullLabel}
                    >
                        {namedFaces.label}
                    </p>
                </div>
            )}

            <div className="absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/80 via-black/35 to-transparent opacity-0 group-hover:opacity-100 transition-opacity">
                <p className="text-xs truncate text-white/90">{photo.name}</p>
                {namedFaces && (
                    <p className="mt-0.5 truncate text-xs text-white/55">{namedFaces.fullLabel}</p>
                )}
            </div>
        </div>
    );
}) as <TPhoto extends PhotoEntry = PhotoEntry>(props: PhotoCardProps<TPhoto>) => ReactNode;
