import { useState, useEffect, useCallback, useRef } from 'react';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut, RotateCw, RotateCcw, FlipHorizontal, FlipVertical, Trash2, Maximize, Minimize, X, Download, Info, Star } from 'lucide-react';
import type { PhotoEntry } from '@/types/fotos';
import type { FaceClusterSummary } from '@/lib/cluster-gallery';
import { EMBEDDING_DIM } from '@refinio/fotos.core';
import { CollapsibleSection } from '@refinio/fotos.ui';
import {getMediaPlaybackKind} from '@refinio/media.core/media-types';
import {
    loadPhotoContentVersions,
    resolveVariantPreviewUrl,
    type PhotoContentVersions,
    type PhotoMediaVariantInfo,
    type PhotoMetadataPatch,
} from '@/lib/photoMetadata';
import { InlineRenameField } from './InlineRenameField';
import { LightboxMetadataPanel } from './LightboxMetadataPanel';
import {TimedMediaPlayer} from './TimedMediaPlayer.js';

const MIN_SCALE = 0.05;
const MAX_SCALE = 20;
const VIEWPORT_PADDING = 16;

interface LightboxProps {
    photos: PhotoEntry[];
    index: number;
    onIndexChange: (index: number) => void;
    onClose: () => void;
    onDelete?: (hash: string) => void;
    onExport?: (photo: PhotoEntry) => Promise<void> | void;
    onFaceSearch?: (embedding: Float32Array) => void;
    onRenameFace?: (clusterId: string, name: string) => Promise<void> | void;
    onDeleteFace?: (clusterId: string) => void;
    /** Existing named people, offered when assigning a face from a photo. */
    people?: FaceClusterSummary[];
    /** Assign the face at faceIndex in the photo to an existing person's identity. */
    onAssociateFace?: (photoHash: string, faceIndex: number, targetClusterId: string) => void;
    onUpdateMetadata?: (hash: string, patch: PhotoMetadataPatch) => Promise<PhotoEntry | void> | void;
    onRestoreVersion?: (hash: string, targetEntryHash: string) => Promise<PhotoEntry | void> | void;
    onCompactVersions?: (hash: string) => Promise<boolean | void> | void;
    keepVersionHistory?: boolean;
    onKeepVersionHistoryChange?: (enabled: boolean) => void;
    loadContentVersions?: (photo: PhotoEntry) => Promise<PhotoContentVersions>;
    resolveVariantUrl?: (variant: PhotoMediaVariantInfo) => Promise<string | null>;
    getFileUrl: (relativePath: string) => Promise<string>;
    mobile?: boolean;
}

function clamp(value: number, min: number, max: number) {
    return Math.min(Math.max(value, min), max);
}

function clampPan(
    pan: { x: number; y: number },
    scale: number,
    rotation: number,
    viewport: HTMLDivElement | null,
    mediaSize: {width: number; height: number} | null,
) {
    if (!viewport || !mediaSize?.width) {
        return { x: 0, y: 0 };
    }

    const rotated = (rotation % 180) !== 0;
    const width = (rotated ? mediaSize.height : mediaSize.width) * scale;
    const height = (rotated ? mediaSize.width : mediaSize.height) * scale;
    const availableWidth = Math.max(viewport.clientWidth - VIEWPORT_PADDING, 0);
    const availableHeight = Math.max(viewport.clientHeight - VIEWPORT_PADDING, 0);
    const maxX = Math.max(0, (width - availableWidth) / 2);
    const maxY = Math.max(0, (height - availableHeight) / 2);

    return {
        x: clamp(pan.x, -maxX, maxX),
        y: clamp(pan.y, -maxY, maxY),
    };
}

export function Lightbox({
    photos,
    index,
    onIndexChange,
    onClose,
    onDelete,
    onExport,
    onFaceSearch,
    onRenameFace,
    onDeleteFace,
    people,
    onAssociateFace,
    onUpdateMetadata,
    onRestoreVersion,
    onCompactVersions,
    keepVersionHistory = false,
    onKeepVersionHistoryChange,
    loadContentVersions = loadPhotoContentVersions,
    resolveVariantUrl = resolveVariantPreviewUrl,
    getFileUrl,
    mobile,
}: LightboxProps) {
    const photo = photos[index];
    const [fullscreen, setFullscreen] = useState(false);
    const [chevronVisible, setChevronVisible] = useState(false);
    const chevronTimer = useRef<ReturnType<typeof setTimeout>>(null);

    const [sidebarOpen, setSidebarOpen] = useState(!mobile);
    const [sectionsOpen, setSectionsOpen] = useState({ faces: true, view: true, actions: true });
    const [editingMetadata, setEditingMetadata] = useState(false);
    const [versions, setVersions] = useState<PhotoContentVersions | null>(null);
    const [versionsLoading, setVersionsLoading] = useState(false);
    const [versionsError, setVersionsError] = useState<string | null>(null);
    const [versionsRevision, setVersionsRevision] = useState(0);
    const [activeVariant, setActiveVariant] = useState<PhotoMediaVariantInfo | null>(null);
    const [activeVariantUrl, setActiveVariantUrl] = useState<string | null>(null);
    const [favoriteBusy, setFavoriteBusy] = useState(false);
    const activeVariantObjectUrlRef = useRef<string | null>(null);

    const mediaKind = activeVariant
        ? getMediaPlaybackKind(activeVariant.label ?? photo.name, activeVariant.mime)
        : getMediaPlaybackKind(photo.name, photo.mimeType);

    // Crossfade transition state
    const [previousImgSrc, setPreviousImgSrc] = useState<string | null>(null);
    const [crossfadeKey, setCrossfadeKey] = useState(0);
    const isInitialLoad = useRef(true);
    const loadedMediaKindRef = useRef<'image' | 'gif' | 'video' | null>(null);

    // Preload cache: sourcePath → resolved URL
    const preloadCache = useRef<Map<string, string>>(new Map());

    // Zoom/pan state
    const [scale, setScale] = useState<number | null>(null); // null = fit mode
    const [pan, setPan] = useState({ x: 0, y: 0 });
    const [rotation, setRotation] = useState(0);
    const [flipH, setFlipH] = useState(false);
    const [flipV, setFlipV] = useState(false);
    const [mediaSize, setMediaSize] = useState<{width: number; height: number} | null>(null);
    const handleMediaReady = useCallback((width: number, height: number) => {
        setMediaSize({width, height});
    }, []);
    const vpRef = useRef<HTMLDivElement>(null);
    const sidebarRef = useRef<HTMLElement>(null);
    const dialogRef = useRef<HTMLDivElement>(null);
    const previouslyFocusedRef = useRef<HTMLElement | null>(null);
    const dragRef = useRef({ active: false, startX: 0, startY: 0, startPanX: 0, startPanY: 0 });
    const [, setViewportRevision] = useState(0);
    const [frozenSidebarWidth, setFrozenSidebarWidth] = useState<number | null>(null);

    useEffect(() => {
        previouslyFocusedRef.current = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        return () => {
            const previous = previouslyFocusedRef.current;
            if (previous?.isConnected) previous.focus();
        };
    }, []);

    useEffect(() => {
        const frame = requestAnimationFrame(() => dialogRef.current?.focus({preventScroll: true}));
        return () => cancelAnimationFrame(frame);
    }, [fullscreen]);

    const handleDialogKeyDown = useCallback((event: React.KeyboardEvent) => {
        if (event.key !== 'Tab') return;
        const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (!focusable?.length) {
            event.preventDefault();
            dialogRef.current?.focus();
            return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }, []);

    // Reset on photo change
    useEffect(() => {
        setScale(null);
        setPan({ x: 0, y: 0 });
        setRotation(0);
        setFlipH(false);
        setFlipV(false);
        setEditingMetadata(false);
        setActiveVariant(null);
    }, [index]);

    // Load content versions (ONE.core metadata versions + media variants)
    const refreshVersions = useCallback(() => {
        setVersionsRevision(rev => rev + 1);
    }, []);

    useEffect(() => {
        let cancelled = false;
        setVersionsLoading(true);
        setVersionsError(null);
        void loadContentVersions(photo).then(loaded => {
            if (!cancelled) {
                setVersions(loaded);
            }
        }).catch(error => {
            if (!cancelled) {
                setVersionsError(error instanceof Error ? error.message : String(error));
            }
        }).finally(() => {
            if (!cancelled) {
                setVersionsLoading(false);
            }
        });
        return () => { cancelled = true; };
    }, [photo, loadContentVersions, versionsRevision]);

    // Resolve preview URL when inspecting a non-original media variant
    useEffect(() => {
        let cancelled = false;
        const revokePrevious = () => {
            if (activeVariantObjectUrlRef.current?.startsWith('blob:')) {
                URL.revokeObjectURL(activeVariantObjectUrlRef.current);
            }
            activeVariantObjectUrlRef.current = null;
        };

        if (!activeVariant) {
            revokePrevious();
            setActiveVariantUrl(null);
            return;
        }

        void resolveVariantUrl(activeVariant).then(url => {
            if (cancelled) {
                if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
                return;
            }
            revokePrevious();
            activeVariantObjectUrlRef.current = url;
            setActiveVariantUrl(url);
        }).catch(() => {
            if (!cancelled) {
                revokePrevious();
                setActiveVariantUrl(null);
            }
        });

        return () => {
            cancelled = true;
            revokePrevious();
        };
    }, [activeVariant, resolveVariantUrl]);

    const handleToggleFavorite = useCallback(async () => {
        if (!onUpdateMetadata || favoriteBusy) return;
        setFavoriteBusy(true);
        try {
            await onUpdateMetadata(photo.hash, { favorite: !photo.favorite });
            refreshVersions();
        } finally {
            setFavoriteBusy(false);
        }
    }, [favoriteBusy, onUpdateMetadata, photo.favorite, photo.hash, refreshVersions]);

    // Navigate
    const goPrev = useCallback(() => { if (index > 0) onIndexChange(index - 1); }, [index, onIndexChange]);
    const goNext = useCallback(() => { if (index < photos.length - 1) onIndexChange(index + 1); }, [index, photos.length, onIndexChange]);

    // Compute fit scale from actual displayed image natural size
    const getFitScale = useCallback(() => {
        const vp = vpRef.current;
        if (!vp || !mediaSize?.width) return 1;
        const natW = mediaSize.width;
        const natH = mediaSize.height;
        const rotated = (rotation % 180) !== 0;
        const imgW = rotated ? natH : natW;
        const imgH = rotated ? natW : natH;
        const availableWidth = Math.max(vp.clientWidth - VIEWPORT_PADDING, 1);
        const availableHeight = Math.max(vp.clientHeight - VIEWPORT_PADDING, 1);
        return Math.min(availableWidth / imgW, availableHeight / imgH, 1);
    }, [mediaSize, rotation]);

    const getEffectiveScale = useCallback(() => {
        return scale ?? getFitScale();
    }, [scale, getFitScale]);

    const zoomFit = useCallback(() => {
        setScale(null);
        setPan({ x: 0, y: 0 });
    }, []);

    const zoom1to1 = useCallback(() => {
        setScale(1);
        setPan({ x: 0, y: 0 });
    }, []);

    const zoomBy = useCallback((factor: number) => {
        setScale(prev => {
            const current = prev ?? getFitScale();
            return clamp(current * factor, MIN_SCALE, MAX_SCALE);
        });
    }, [getFitScale]);

    const rotate90 = useCallback((deg: number) => {
        setRotation(prev => ((prev + deg) % 360 + 360) % 360);
        setPan({ x: 0, y: 0 });
        // Reset to fit when rotating in fit mode
        if (scale === null) setScale(null);
    }, [scale]);

    // Fullscreen chevron
    const showChevron = useCallback(() => {
        setChevronVisible(true);
        if (chevronTimer.current) clearTimeout(chevronTimer.current);
        chevronTimer.current = setTimeout(() => setChevronVisible(false), 5000);
    }, []);

    // Keyboard
    useEffect(() => {
        const handler = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' && e.target instanceof Element && e.target.closest('input, select, textarea, video, [contenteditable="true"], [data-media-controls]')) return;
            switch (e.key) {
                case 'Escape':
                    if (editingMetadata) { setEditingMetadata(false); }
                    else if (fullscreen) { setFullscreen(false); setChevronVisible(false); }
                    else onClose();
                    break;
                case 'ArrowLeft': goPrev(); break;
                case 'ArrowRight': goNext(); break;
                case 'f': case 'F':
                    if (fullscreen) { setFullscreen(false); setChevronVisible(false); }
                    else zoomFit();
                    break;
                case '1': zoom1to1(); break;
                case '=': case '+': zoomBy(1.25); break;
                case '-': zoomBy(0.8); break;
                case 'r': case 'R': rotate90(e.shiftKey ? -90 : 90); break;
                case 'l': case 'L': rotate90(-90); break;
                case 'h': case 'H': setFlipH(p => !p); break;
                case 'v': case 'V': setFlipV(p => !p); break;
                case 'i': case 'I': setSidebarOpen(p => !p); break;
                case 'Delete': case 'Backspace': if (onDelete) onDelete(photo.hash); break;
            }
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, [index, fullscreen, editingMetadata, photo, onClose, goPrev, goNext, zoomFit, zoom1to1, zoomBy, rotate90, onDelete]);

    // Mouse drag (only when zoomed/panned)
    const onMouseDown = useCallback((e: React.MouseEvent) => {
        if (e.target instanceof Element && e.target.closest('input, button, video, [data-media-controls]')) return;
        if (e.button !== 0 || scale === null) return;
        dragRef.current = { active: true, startX: e.clientX, startY: e.clientY, startPanX: pan.x, startPanY: pan.y };
        e.preventDefault();
    }, [scale, pan]);

    useEffect(() => {
        const onMove = (e: MouseEvent) => {
            const d = dragRef.current;
            if (!d.active) return;
            setPan({ x: d.startPanX + (e.clientX - d.startX), y: d.startPanY + (e.clientY - d.startY) });
        };
        const onUp = () => { dragRef.current.active = false; };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
    }, []);

    useEffect(() => {
        if (fullscreen) {
            setFrozenSidebarWidth(null);
            return;
        }

        const sidebar = sidebarRef.current;
        if (!sidebar) {
            return;
        }

        const nextWidth = Math.round(sidebar.getBoundingClientRect().width);
        if (nextWidth > 0) {
            setFrozenSidebarWidth(current => current === nextWidth ? current : nextWidth);
        }
    }, [fullscreen]);

    useEffect(() => {
        if (typeof ResizeObserver === 'undefined') {
            return;
        }

        const viewport = vpRef.current;
        if (!viewport) {
            return;
        }

        let frame = 0;
        const syncViewport = () => {
            if (frame) {
                cancelAnimationFrame(frame);
            }

            frame = window.requestAnimationFrame(() => {
                if (!mediaSize?.width) {
                    setViewportRevision(revision => revision + 1);
                    return;
                }

                if (scale === null) {
                    // Fit mode should only refresh the image scale, not the surrounding chrome.
                    setViewportRevision(revision => revision + 1);
                    return;
                }

                setPan(current => {
                    const next = clampPan(current, scale, rotation, viewport, mediaSize);
                    return next.x === current.x && next.y === current.y ? current : next;
                });
            });
        };

        const observer = new ResizeObserver(syncViewport);
        observer.observe(viewport);
        syncViewport();

        return () => {
            if (frame) {
                cancelAnimationFrame(frame);
            }
            observer.disconnect();
        };
    }, [mediaSize, rotation, scale]);

    // Wheel zoom. React's wheel listener is passive in this path, so bind natively.
    useEffect(() => {
        const viewport = vpRef.current;
        if (!viewport) return;

        const onWheel = (event: WheelEvent) => {
            if (event.target instanceof Element && event.target.closest('input, button, video, [data-media-controls]')) return;
            event.preventDefault();
            const factor = event.deltaY < 0 ? 1.15 : 0.87;
            zoomBy(factor);
        };

        viewport.addEventListener('wheel', onWheel, {passive: false});
        return () => viewport.removeEventListener('wheel', onWheel);
    }, [zoomBy]);

    // Double click toggle fit/1:1
    const onDblClick = useCallback((event: React.MouseEvent) => {
        if (event.target instanceof Element && event.target.closest('input, button, video, [data-media-controls]')) return;
        if (scale === null) zoom1to1();
        else zoomFit();
    }, [scale, zoom1to1, zoomFit]);

    // Click on viewport: fullscreen shows chevron, otherwise navigate
    const onViewportClick = useCallback((e: React.MouseEvent) => {
        if (e.target instanceof Element && e.target.closest('input, button, video, [data-media-controls]')) return;
        if (dragRef.current.active) return;
        const vp = vpRef.current;
        if (!vp) return;

        if (fullscreen) {
            showChevron();
            return;
        }

        const rect = vp.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const third = rect.width / 3;
        if (x < third) goPrev();
        else if (x > third * 2) goNext();
    }, [fullscreen, showChevron, goPrev, goNext]);

    // Touch swipe / pan / pinch zoom
    const touchStartRef = useRef({ x: 0, y: 0, time: 0 });
    const pinchStartDist = useRef(0);
    const pinchStartScale = useRef(1);
    const isPinching = useRef(false);

    const onTouchStart = useCallback((e: React.TouchEvent) => {
        if (e.target instanceof Element && e.target.closest('input, button, video, [data-media-controls]')) return;
        if (e.touches.length === 1) {
            const t = e.touches[0];
            touchStartRef.current = { x: t.clientX, y: t.clientY, time: Date.now() };
            
            // Allow drag panning if zoomed in
            if (scale !== null) {
                dragRef.current = {
                    active: true,
                    startX: t.clientX,
                    startY: t.clientY,
                    startPanX: pan.x,
                    startPanY: pan.y
                };
            }
        } else if (e.touches.length === 2) {
            // Cancel single touch drag
            dragRef.current.active = false;
            
            // Calculate pinch distance
            const t1 = e.touches[0];
            const t2 = e.touches[1];
            const dx = t1.clientX - t2.clientX;
            const dy = t1.clientY - t2.clientY;
            pinchStartDist.current = Math.sqrt(dx * dx + dy * dy);
            pinchStartScale.current = scale ?? getFitScale();
            isPinching.current = true;
        }
    }, [scale, pan, getFitScale]);

    const onTouchMove = useCallback((e: React.TouchEvent) => {
        if (e.touches.length === 1 && dragRef.current.active) {
            const t = e.touches[0];
            const dx = t.clientX - dragRef.current.startX;
            const dy = t.clientY - dragRef.current.startY;
            setPan({
                x: dragRef.current.startPanX + dx,
                y: dragRef.current.startPanY + dy
            });
            if (e.cancelable) e.preventDefault();
        } else if (e.touches.length === 2 && isPinching.current && pinchStartDist.current > 0) {
            const t1 = e.touches[0];
            const t2 = e.touches[1];
            const dx = t1.clientX - t2.clientX;
            const dy = t1.clientY - t2.clientY;
            const dist = Math.sqrt(dx * dx + dy * dy);
            
            const factor = dist / pinchStartDist.current;
            const nextScale = clamp(pinchStartScale.current * factor, MIN_SCALE, MAX_SCALE);
            setScale(nextScale);
            if (e.cancelable) e.preventDefault();
        }
    }, []);

    const onTouchEnd = useCallback((e: React.TouchEvent) => {
        if (isPinching.current) {
            isPinching.current = false;
            pinchStartDist.current = 0;
            return;
        }

        if (dragRef.current.active) {
            dragRef.current.active = false;
            return;
        }

        if (scale === null && e.changedTouches.length > 0) {
            const t = e.changedTouches[0];
            const dx = t.clientX - touchStartRef.current.x;
            const dy = t.clientY - touchStartRef.current.y;
            const dt = Date.now() - touchStartRef.current.time;

            if (dt < 400 && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
                if (dx < 0) goNext();
                else goPrev();
            } else if (fullscreen) {
                showChevron();
            }
        }
    }, [scale, goNext, goPrev, fullscreen, showChevron]);

    // Load full-size image
    const [imgSrc, setImgSrc] = useState('');
    const [imgLoaded, setImgLoaded] = useState(false);
    const [sourceError, setSourceError] = useState<string | null>(null);
    useEffect(() => {
        // Capture the old image for crossfade (skip on initial load)
        if (!isInitialLoad.current && loadedMediaKindRef.current === 'image' && mediaKind === 'image') {
            setImgSrc(prev => {
                if (prev) setPreviousImgSrc(prev);
                return '';
            });
            setCrossfadeKey(k => k + 1);
        } else {
            setImgSrc('');
            setPreviousImgSrc(null);
        }
        isInitialLoad.current = false;
        loadedMediaKindRef.current = null;
        setImgLoaded(false);
        setMediaSize(null);
        setSourceError(null);

        const sourcePath = photo.sourcePath;
        let cancelled = false;
        if (sourcePath) {
            const acceptUrl = (url: string) => {
                if (cancelled) return;
                loadedMediaKindRef.current = mediaKind;
                setImgSrc(url);
            };
            // Check preload cache first
            const cached = preloadCache.current.get(sourcePath);
            if (cached) {
                acceptUrl(cached);
            } else {
                getFileUrl(sourcePath).then(url => {
                    preloadCache.current.set(sourcePath, url);
                    acceptUrl(url);
                }).catch(error => {
                    if (cancelled) return;
                    const detail = error instanceof Error ? error.message : String(error);
                    setSourceError(`Unable to load “${photo.name}”: ${detail}`);
                });
            }
        }
        return () => { cancelled = true; };
    }, [mediaKind, photo.name, photo.sourcePath, getFileUrl]);

    // Preload adjacent images
    useEffect(() => {
        const preloadIndex = (i: number) => {
            const p = photos[i];
            const sourcePath = p?.sourcePath;
            if (!sourcePath || getMediaPlaybackKind(p.name, p.mimeType) !== 'image' || preloadCache.current.has(sourcePath)) return;
            getFileUrl(sourcePath).then(url => {
                preloadCache.current.set(sourcePath, url);
                // Trigger browser image decode/cache
                const img = new Image();
                img.src = url;
            }).catch(() => {});
        };
        preloadIndex(index - 1);
        preloadIndex(index + 1);
    }, [index, photos, getFileUrl]);

    // Clear crossfade layer after transition completes
    useEffect(() => {
        if (!previousImgSrc) return;
        const timer = setTimeout(() => setPreviousImgSrc(null), 350);
        return () => clearTimeout(timer);
    }, [previousImgSrc, crossfadeKey]);

    // Build image style
    const displayedSrc = activeVariantUrl ?? imgSrc;
    const isFit = scale === null;
    const effectiveScale = getEffectiveScale();
    const scaleX = flipH ? -effectiveScale : effectiveScale;
    const scaleY = flipV ? -effectiveScale : effectiveScale;

    const imgStyle: React.CSSProperties = isFit && rotation === 0 && !flipH && !flipV
        ? {
            // Simple fit mode — absolute centered, browser handles EXIF orientation
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            maxWidth: 'calc(100% - 16px)',
            maxHeight: 'calc(100% - 16px)',
            width: 'auto',
            height: 'auto',
        }
        : {
            // Manual transform mode for zoom/rotate/flip
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px) rotate(${rotation}deg) scale(${scaleX}, ${scaleY})`,
            width: 'auto',
            height: 'auto',
        };

    const viewport = (
        <div
            ref={vpRef}
            className={`flex-1 h-full overflow-hidden relative ${scale !== null ? 'cursor-grab active:cursor-grabbing' : ''}`}
            onMouseDown={onMouseDown}
            onDoubleClick={onDblClick}
            onClick={onViewportClick}
            onTouchStart={onTouchStart}
            onTouchMove={onTouchMove}
            onTouchEnd={onTouchEnd}
        >
            {/* Crossfade: previous image fading out */}
            {mediaKind === 'image' && previousImgSrc && (
                <img
                    key={`prev-${crossfadeKey}`}
                    src={previousImgSrc}
                    alt=""
                    className="select-none pointer-events-none"
                    draggable={false}
                    style={{
                        ...imgStyle,
                        opacity: 0,
                        transition: 'opacity 300ms ease',
                        zIndex: 0,
                    }}
                    // Start visible then animate to 0 via CSS
                    ref={el => {
                        if (el) {
                            el.style.opacity = '1';
                            requestAnimationFrame(() => { el.style.opacity = '0'; });
                        }
                    }}
                />
            )}

            {sourceError && !activeVariantUrl ? (
                <div className="absolute inset-0 flex items-center justify-center p-8 text-center text-sm text-red-200/80" style={{zIndex: 2}}>
                    {sourceError}
                </div>
            ) : displayedSrc && mediaKind === 'image' ? (
                <img
                    src={displayedSrc}
                    alt={photo.name}
                    className="select-none"
                    draggable={false}
                    onLoad={event => {
                        setMediaSize({
                            width: event.currentTarget.naturalWidth,
                            height: event.currentTarget.naturalHeight,
                        });
                        setImgLoaded(true);
                    }}
                    onError={() => setSourceError(`Unable to display “${photo.name}” as an image.`)}
                    style={{
                        ...imgStyle,
                        opacity: previousImgSrc && !activeVariantUrl ? 0 : 1,
                        transition: previousImgSrc && !activeVariantUrl ? 'opacity 300ms ease' : undefined,
                        zIndex: 1,
                    }}
                    ref={el => {
                        if (el && previousImgSrc && !activeVariantUrl) {
                            el.style.opacity = '0';
                            requestAnimationFrame(() => { el.style.opacity = '1'; });
                        }
                    }}
                />
            ) : displayedSrc && mediaKind === 'gif' ? (
                <TimedMediaPlayer
                    key={`${photo.hash}:${displayedSrc}`}
                    src={displayedSrc}
                    name={photo.name}
                    mediaStyle={imgStyle}
                    onReady={handleMediaReady}
                    onLoadStateChange={setImgLoaded}
                />
            ) : displayedSrc && mediaKind === 'video' ? (
                <video
                    key={`${photo.hash}:${displayedSrc}`}
                    src={displayedSrc}
                    aria-label={`Video: ${photo.name}`}
                    controls
                    playsInline
                    preload="metadata"
                    className="select-none"
                    style={{...imgStyle, zIndex: 1}}
                    onLoadedMetadata={event => {
                        setMediaSize({
                            width: event.currentTarget.videoWidth,
                            height: event.currentTarget.videoHeight,
                        });
                        setImgLoaded(true);
                    }}
                    onError={event => {
                        const code = event.currentTarget.error?.code;
                        const detail = code ? ` (media error ${code})` : '';
                        setSourceError(`Unable to play “${photo.name}”${detail}.`);
                    }}
                    onClick={event => event.stopPropagation()}
                    onDoubleClick={event => event.stopPropagation()}
                    onMouseDown={event => event.stopPropagation()}
                    onTouchStart={event => event.stopPropagation()}
                    onTouchMove={event => event.stopPropagation()}
                    onTouchEnd={event => event.stopPropagation()}
                />
            ) : (
                <div className="absolute inset-0 flex items-center justify-center text-white/55" style={{ zIndex: 1 }}>
                    {photo.sourcePath ? (
                        /* Loading spinner */
                        <div className="flex flex-col items-center gap-3">
                            <div className="w-8 h-8 border-2 border-white/10 border-t-white/40 rounded-full animate-spin" />
                        </div>
                    ) : (
                        <p>No image data — photo is in reference mode</p>
                    )}
                </div>
            )}

            {/* Spinner overlay while full image is decoding (src set but not yet loaded) */}
            {displayedSrc && mediaKind !== 'gif' && !imgLoaded && !sourceError && (
                <div className="absolute inset-0 flex items-center justify-center z-[2] pointer-events-none">
                    <div className="w-8 h-8 border-2 border-white/10 border-t-white/40 rounded-full animate-spin" />
                </div>
            )}

            {activeVariant && (
                <div
                    className="absolute top-4 left-4 z-30 flex items-center gap-2 rounded-full border border-white/15 bg-black/75 px-3 py-1.5 text-xs text-white/85 backdrop-blur-sm"
                    onClick={event => event.stopPropagation()}
                >
                    <span>Viewing {activeVariant.role} variant</span>
                    <button
                        type="button"
                        onClick={() => setActiveVariant(null)}
                        className="text-accent hover:underline"
                    >
                        Back to original
                    </button>
                </div>
            )}
        </div>
    );

    // --- FULLSCREEN MODE ---
    if (fullscreen) {
        return (
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-label={`Photo viewer: ${photo.name}`}
                tabIndex={-1}
                onKeyDown={handleDialogKeyDown}
                className="fixed inset-0 z-[60] flex bg-media-stage animate-[fadeIn_200ms_ease]"
            >
                {viewport}

                <div className={`absolute top-4 left-1/2 -translate-x-1/2 text-white/55 text-xs tabular-nums transition-opacity duration-500 ${chevronVisible ? 'opacity-100' : 'opacity-0'}`}>
                    {index + 1} / {photos.length}
                </div>

                {/* Back to gallery */}
                <button
                    onClick={() => { setFullscreen(false); setChevronVisible(false); onClose(); }}
                    className={`fixed bottom-6 right-[4.75rem] z-[70] flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white/50 backdrop-blur-sm transition-opacity duration-500 hover:text-white/70 ${chevronVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                    aria-label="Back to gallery"
                >
                    <ChevronLeft className="w-5 h-5" />
                </button>

                {/* Exit fullscreen */}
                <button
                    onClick={() => { setFullscreen(false); setChevronVisible(false); }}
                    className={`fixed bottom-6 right-4 z-[70] flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white/50 backdrop-blur-sm transition-opacity duration-500 hover:text-white/70 ${chevronVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
                    aria-label="Exit fullscreen"
                >
                    <Minimize className="w-5 h-5" />
                </button>
            </div>
        );
    }

    // --- IMAGE VIEW MODE ---
    return (
        <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Photo viewer: ${photo.name}`}
            tabIndex={-1}
            onKeyDown={handleDialogKeyDown}
            className={`fixed inset-0 z-[60] flex bg-media-stage animate-[fadeIn_200ms_ease] ${mobile ? 'flex-col' : 'flex-row'}`}
        >
            <div className={mobile
                ? (sidebarOpen ? 'h-[42dvh] min-h-[180px] w-full shrink-0 relative' : 'flex-1 min-h-0 w-full relative')
                : 'flex-1 min-w-0 relative'
            }>
                {viewport}
                <button
                    onClick={(event) => {
                        event.stopPropagation();
                        setSidebarOpen(o => !o);
                    }}
                    className={`absolute top-4 right-[4.75rem] z-30 flex h-11 w-11 items-center justify-center rounded-full border transition-colors bg-black/70 backdrop-blur-sm ${
                        sidebarOpen
                            ? 'border-accent text-accent'
                            : 'border-white/15 text-white/65 hover:text-white'
                    }`}
                    aria-label="Toggle details sidebar"
                    title="Toggle details sidebar (I)"
                >
                    <Info className="w-4 h-4" />
                </button>
                <button
                    onClick={(event) => {
                        event.stopPropagation();
                        onClose();
                    }}
                    className="absolute top-4 right-4 z-30 flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white/55 backdrop-blur-sm transition-colors hover:text-white/80"
                    aria-label="Close image view"
                    title="Close image view (Esc)"
                >
                    <X className="w-4 h-4" />
                </button>
            </div>

            {sidebarOpen && (
                <aside
                    ref={sidebarRef}
                    data-details-placement={mobile ? 'below' : 'side'}
                    className={mobile
                        ? 'flex-1 min-h-0 w-full overflow-hidden flex flex-col bg-panel text-ink border-t border-line-subtle'
                        : 'w-80 h-full min-h-0 overflow-hidden flex flex-col bg-panel text-ink border-l border-line-subtle shrink-0 max-md:w-72'
                    }
                    style={!mobile && frozenSidebarWidth !== null ? { width: `${frozenSidebarWidth}px` } : undefined}
                >
                    {/* Header — matches gallery sidebar tab bar shape */}
                    <div className="flex items-center border-b border-line-subtle">
                        <div className="flex-1 px-3 py-2 min-w-0">
                            <div className="text-xs font-medium tracking-wide uppercase text-ink truncate" title={photo.name}>{photo.name}</div>
                            <div className="text-xs text-ink-muted tabular-nums mt-0.5">{index + 1} of {photos.length}</div>
                        </div>
                        {onUpdateMetadata && (
                            <button
                                type="button"
                                disabled={favoriteBusy}
                                onClick={() => { void handleToggleFavorite(); }}
                                aria-label={photo.favorite ? 'Remove from favorites' : 'Add to favorites'}
                                title={photo.favorite ? 'Remove from favorites' : 'Add to favorites'}
                                className="p-2.5 mr-1 text-ink-muted hover:text-ink transition-colors disabled:opacity-40 shrink-0"
                            >
                                <Star className={`w-4 h-4 ${photo.favorite ? 'fill-amber-400 text-amber-400' : ''}`} />
                            </button>
                        )}
                        {mobile && (
                            <button
                                type="button"
                                onClick={() => setSidebarOpen(false)}
                                className="p-2.5 mr-1 text-ink-muted hover:text-ink shrink-0"
                                aria-label="Hide details"
                                title="Hide details"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        )}
                    </div>

                {/* Scrollable content */}
                <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-5">
                    <LightboxMetadataPanel
                        photo={photo}
                        mediaSize={mediaSize}
                        versions={versions}
                        versionsLoading={versionsLoading}
                        versionsError={versionsError}
                        activeVariantHash={activeVariant?.variantHash ?? null}
                        onSelectVariant={setActiveVariant}
                        onUpdateMetadata={onUpdateMetadata}
                        onRestoreVersion={onRestoreVersion}
                        onCompactVersions={onCompactVersions}
                        keepVersionHistory={keepVersionHistory}
                        onKeepVersionHistoryChange={onKeepVersionHistoryChange}
                        editing={editingMetadata}
                        onEditingChange={setEditingMetadata}
                        onRefreshVersions={refreshVersions}
                    />

                    {/* Faces */}
                    {photo.faces && photo.faces.count > 0 && (
                        <CollapsibleSection
                            label="Faces"
                            open={sectionsOpen.faces}
                            onOpenChange={open => setSectionsOpen(prev => ({ ...prev, faces: open }))}
                            actions={<span className="text-[11px] text-ink-muted tabular-nums">{photo.faces.count}</span>}
                        >
                            <FaceCrops photo={photo} getFileUrl={getFileUrl} onFaceSearch={onFaceSearch} onRenameFace={onRenameFace} onDeleteFace={onDeleteFace} people={people} onAssociateFace={onAssociateFace} />
                        </CollapsibleSection>
                    )}

                    {/* View controls */}
                    <CollapsibleSection
                        label="View"
                        open={sectionsOpen.view}
                        onOpenChange={open => setSectionsOpen(prev => ({ ...prev, view: open }))}
                    >
                        <div className="grid grid-cols-4 gap-1">
                            <CtrlBtn onClick={zoomFit} active={isFit} title="Fit (F)"><Maximize className="w-3.5 h-3.5" /></CtrlBtn>
                            <CtrlBtn onClick={zoom1to1} active={scale === 1} title="1:1"><span className="text-xs font-mono">1:1</span></CtrlBtn>
                            <CtrlBtn onClick={() => zoomBy(0.8)} title="Zoom out (-)"><ZoomOut className="w-3.5 h-3.5" /></CtrlBtn>
                            <CtrlBtn onClick={() => zoomBy(1.25)} title="Zoom in (+)"><ZoomIn className="w-3.5 h-3.5" /></CtrlBtn>
                        </div>
                        <p className="text-xs text-ink-muted text-center tabular-nums mt-1">{Math.round(effectiveScale * 100)}%</p>
                        <div className="grid grid-cols-4 gap-1 mt-1">
                            <CtrlBtn onClick={() => rotate90(-90)} title="Rotate left (L)"><RotateCcw className="w-3.5 h-3.5" /></CtrlBtn>
                            <CtrlBtn onClick={() => rotate90(90)} title="Rotate right (R)"><RotateCw className="w-3.5 h-3.5" /></CtrlBtn>
                            <CtrlBtn onClick={() => setFlipH(p => !p)} active={flipH} title="Flip H"><FlipHorizontal className="w-3.5 h-3.5" /></CtrlBtn>
                            <CtrlBtn onClick={() => setFlipV(p => !p)} active={flipV} title="Flip V"><FlipVertical className="w-3.5 h-3.5" /></CtrlBtn>
                        </div>
                    </CollapsibleSection>

                    {/* Delete */}
                    {(onExport || onDelete) && (
                        <CollapsibleSection
                            label="Actions"
                            open={sectionsOpen.actions}
                            onOpenChange={open => setSectionsOpen(prev => ({ ...prev, actions: open }))}
                        >
                            <div className="space-y-2">
                                {onExport && (
                                    <button
                                        onClick={() => { void onExport(photo); }}
                                        className="flex items-center gap-2 text-xs text-success hover:opacity-80 transition-opacity"
                                    >
                                        <Download className="w-3.5 h-3.5" />
                                        Export to Photos
                                    </button>
                                )}
                                {onDelete && (
                                    <button
                                        onClick={() => onDelete(photo.hash)}
                                        className="flex items-center gap-2 text-xs text-danger hover:text-danger-hover transition-colors"
                                    >
                                        <Trash2 className="w-3.5 h-3.5" />
                                        Delete photo
                                    </button>
                                )}
                            </div>
                        </CollapsibleSection>
                    )}
                </div>

            </aside>
            )}

            {/* Fullscreen — fixed circle, bottom-right (hidden while mobile details sit below image) */}
            {(!mobile || !sidebarOpen) && (
                <button
                    onClick={() => setFullscreen(true)}
                    className="fixed bottom-6 right-4 z-[70] flex h-11 w-11 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white/55 backdrop-blur-sm transition-colors hover:text-white/70"
                    aria-label="Fullscreen"
                    title="Fullscreen"
                >
                    <ChevronRight className="w-5 h-5" />
                </button>
            )}
        </div>
    );
}

function CtrlBtn({ onClick, active, title, children }: {
    onClick: () => void; active?: boolean; title: string; children: React.ReactNode;
}) {
    return (
        <button
            onClick={onClick}
            title={title}
            className={`flex items-center justify-center p-2 rounded text-sm transition-colors ${
                active
                    ? 'bg-active text-ink border border-accent-border'
                    : 'text-ink-muted border border-transparent hover:text-ink hover:bg-hover'
            }`}
        >
            {children}
        </button>
    );
}

function FaceCrops({ photo, getFileUrl, onFaceSearch, onRenameFace, onDeleteFace, people, onAssociateFace }: {
    photo: PhotoEntry;
    getFileUrl: (path: string) => Promise<string>;
    onFaceSearch?: (embedding: Float32Array) => void;
    onRenameFace?: (clusterId: string, name: string) => Promise<void> | void;
    onDeleteFace?: (clusterId: string) => void;
    people?: FaceClusterSummary[];
    onAssociateFace?: (photoHash: string, faceIndex: number, targetClusterId: string) => void;
}) {
    const faces = photo.faces!;
    return (
        <div className="space-y-2">
            {faces.crops.map((cropPath, i) => (
                <FaceCropRow
                    key={i}
                    cropPath={cropPath}
                    index={i}
                    score={faces.scores[i]}
                    name={faces.names?.[i]}
                    clusterId={faces.clusterIds?.[i]}
                    embeddings={faces.embeddings}
                    getFileUrl={getFileUrl}
                    onFaceSearch={onFaceSearch}
                    onRename={onRenameFace}
                    onDelete={onDeleteFace}
                    people={people}
                    onAssociate={
                        onAssociateFace
                            ? (targetClusterId) => onAssociateFace(photo.hash, i, targetClusterId)
                            : undefined
                    }
                />
            ))}
        </div>
    );
}

function FaceCropRow({ cropPath, index, score, name, clusterId, embeddings, getFileUrl, onFaceSearch, onRename, onDelete, people, onAssociate }: {
    cropPath: string;
    index: number;
    score: number;
    name?: string;
    clusterId?: string;
    embeddings: Float32Array | null;
    getFileUrl: (path: string) => Promise<string>;
    onFaceSearch?: (embedding: Float32Array) => void;
    onRename?: (clusterId: string, name: string) => Promise<void> | void;
    onDelete?: (clusterId: string) => void;
    people?: FaceClusterSummary[];
    onAssociate?: (targetClusterId: string) => void;
}) {
    const [src, setSrc] = useState('');

    useEffect(() => {
        if (!cropPath) return;
        let cancelled = false;
        getFileUrl(cropPath).then(url => { if (!cancelled) setSrc(url); }).catch(() => {});
        return () => { cancelled = true; };
    }, [cropPath, getFileUrl]);

    const handleSearch = () => {
        if (!onFaceSearch || !embeddings) return;
        const emb = embeddings.slice(index * EMBEDDING_DIM, (index + 1) * EMBEDDING_DIM);
        onFaceSearch(emb);
    };

    return (
        <div className="flex items-center gap-2 rounded-md border border-line-subtle bg-subtle px-2 py-1.5">
            <button
                type="button"
                onClick={handleSearch}
                aria-label={`Find photos with face ${index + 1}`}
                title={`Face ${index + 1} (${(score * 100).toFixed(0)}%) — click to find similar`}
                className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-line transition-colors hover:border-line-strong"
            >
                {src ? (
                    <img src={src} alt={`Face ${index + 1}`} className="w-full h-full object-cover" />
                ) : (
                    <div className="w-full h-full bg-hover flex items-center justify-center text-xs text-ink-muted">
                        {index + 1}
                    </div>
                )}
            </button>
            <div className="min-w-0 flex-1">
                {clusterId && onRename ? (
                    <InlineRenameField
                        value={name}
                        fallback={`Face ${index + 1}`}
                        onSubmit={nextName => onRename(clusterId, nextName)}
                    />
                ) : (
                    <div className="truncate text-xs text-ink">{name && name !== 'Unknown' ? name : `Face ${index + 1}`}</div>
                )}
                <div className="text-xs text-ink-muted">{(score * 100).toFixed(0)}% confidence</div>
                {onAssociate && people && people.length > 0 && (
                    <select
                        value=""
                        aria-label="Assign this face to an existing person"
                        onClick={event => event.stopPropagation()}
                        onChange={event => {
                            const target = event.target.value;
                            if (target) {
                                onAssociate(target);
                            }
                            event.target.value = '';
                        }}
                        className="mt-1 w-full rounded-md border border-line bg-field px-1.5 py-1 text-xs text-ink-secondary focus:border-accent focus:outline-none"
                    >
                        <option value="">This is…</option>
                        {people.map(person => {
                            const target = person.memberClusterIds[0] ?? person.clusterId;
                            return (
                                <option key={person.clusterId} value={target}>
                                    {(person.personName ?? person.label).trim() || 'Unnamed person'}
                                </option>
                            );
                        })}
                    </select>
                )}
            </div>
            {onDelete && clusterId && (
                <button
                    onClick={event => {
                        event.stopPropagation();
                        onDelete(clusterId);
                    }}
                    onKeyDown={event => event.stopPropagation()}
                    className="text-ink-muted hover:text-danger transition-colors"
                    title="Delete face"
                >
                    <Trash2 className="h-3 w-3" />
                </button>
            )}
        </div>
    );
}
