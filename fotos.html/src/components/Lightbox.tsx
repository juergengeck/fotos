import { useState, useEffect, useCallback, useRef } from 'react';
import {
    X,
    ChevronLeft,
    ChevronRight,
    ZoomIn,
    ZoomOut,
    RotateCw,
    RotateCcw,
    FlipHorizontal,
    FlipVertical,
    Trash2,
    Maximize,
    Info,
    Star,
} from 'lucide-react';
import type { FotosMetadataPatch } from '@refinio/fotos.core';
import { EMBEDDING_DIM } from '@refinio/fotos.core/faces';
import { CollapsibleSection, PhotoMetadataPanel } from '@refinio/fotos.ui';
import type { PhotoEntry } from '@/types/fotos';

interface LightboxProps {
    photos: PhotoEntry[];
    index: number;
    onIndexChange: (index: number) => void;
    onClose: () => void;
    onDelete?: (hash: string) => void;
    onFaceSearch?: (embedding: Float32Array) => void;
    onUpdateMetadata?: (hash: string, patch: FotosMetadataPatch) => Promise<PhotoEntry | void> | void;
    getFileUrl: (relativePath: string) => Promise<string>;
}

interface ViewState {
    scale: number;
    panX: number;
    panY: number;
    rotation: number;
    flipH: boolean;
    flipV: boolean;
    mode: 'fit' | '1:1' | 'custom';
    natW: number;
    natH: number;
}

const INITIAL_VIEW: ViewState = {
    scale: 1, panX: 0, panY: 0, rotation: 0,
    flipH: false, flipV: false, mode: 'fit', natW: 0, natH: 0,
};

function useIsNarrowViewport(): boolean {
    const [narrow, setNarrow] = useState(() => (typeof window !== 'undefined' ? window.innerWidth < 768 : false));

    useEffect(() => {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        const media = window.matchMedia('(max-width: 767px)');
        const update = () => setNarrow(media.matches);
        update();
        media.addEventListener('change', update);
        return () => media.removeEventListener('change', update);
    }, []);

    return narrow;
}

export function Lightbox({
    photos,
    index,
    onIndexChange,
    onClose,
    onDelete,
    onFaceSearch,
    onUpdateMetadata,
    getFileUrl,
}: LightboxProps) {
    const photo = photos[index];
    const narrow = useIsNarrowViewport();
    const [detailsOpen, setDetailsOpen] = useState(true);
    const [sectionsOpen, setSectionsOpen] = useState({ faces: true, view: true, actions: true });
    const [editingMetadata, setEditingMetadata] = useState(false);
    const [favoriteBusy, setFavoriteBusy] = useState(false);
    const [vw, setVw] = useState<ViewState>(INITIAL_VIEW);
    const vpRef = useRef<HTMLDivElement>(null);
    const imgRef = useRef<HTMLImageElement>(null);
    const dragRef = useRef({ active: false, startX: 0, startY: 0, startPanX: 0, startPanY: 0 });

    // Reset view and editor on photo change
    useEffect(() => {
        setVw(INITIAL_VIEW);
        setEditingMetadata(false);
    }, [index]);

    const fitScale = useCallback((natW: number, natH: number, rotation: number) => {
        const vp = vpRef.current;
        if (!vp || !natW) return 1;
        const rotated = (rotation % 180) !== 0;
        const imgW = rotated ? natH : natW;
        const imgH = rotated ? natW : natH;
        return Math.min(Math.max(vp.clientWidth - 16, 1) / imgW, Math.max(vp.clientHeight - 16, 1) / imgH, 1);
    }, []);

    const center = useCallback((scale: number, natW: number, natH: number, rotation: number) => {
        const vp = vpRef.current;
        if (!vp) return { panX: 0, panY: 0 };
        const rotated = (rotation % 180) !== 0;
        const dispW = (rotated ? natH : natW) * scale;
        const dispH = (rotated ? natW : natH) * scale;
        return { panX: (vp.clientWidth - dispW) / 2, panY: (vp.clientHeight - dispH) / 2 };
    }, []);

    // Refit image whenever viewport dimensions change (e.g. toggling details pane)
    useEffect(() => {
        const vp = vpRef.current;
        if (!vp || typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(() => {
            setVw(prev => {
                if (!prev.natW || prev.mode !== 'fit') return prev;
                const s = fitScale(prev.natW, prev.natH, prev.rotation);
                const c = center(s, prev.natW, prev.natH, prev.rotation);
                return { ...prev, scale: s, ...c };
            });
        });
        observer.observe(vp);
        return () => observer.disconnect();
    }, [fitScale, center]);

    const handleImgLoad = useCallback(() => {
        const img = imgRef.current;
        if (!img) return;
        const natW = img.naturalWidth;
        const natH = img.naturalHeight;
        const scale = fitScale(natW, natH, 0);
        const { panX, panY } = center(scale, natW, natH, 0);
        setVw({ ...INITIAL_VIEW, scale, panX, panY, natW, natH });
    }, [fitScale, center]);

    const zoomFit = useCallback(() => {
        setVw(prev => {
            const s = fitScale(prev.natW, prev.natH, prev.rotation);
            const c = center(s, prev.natW, prev.natH, prev.rotation);
            return { ...prev, scale: s, ...c, mode: 'fit' };
        });
    }, [fitScale, center]);

    const zoom1to1 = useCallback(() => {
        setVw(prev => {
            const c = center(1, prev.natW, prev.natH, prev.rotation);
            return { ...prev, scale: 1, ...c, mode: '1:1' };
        });
    }, [center]);

    const zoomBy = useCallback((factor: number) => {
        setVw(prev => {
            const vp = vpRef.current;
            if (!vp) return prev;
            const cx = vp.clientWidth / 2, cy = vp.clientHeight / 2;
            const newScale = Math.max(0.05, Math.min(20, prev.scale * factor));
            const ratio = newScale / prev.scale;
            return {
                ...prev,
                scale: newScale,
                panX: cx - ratio * (cx - prev.panX),
                panY: cy - ratio * (cy - prev.panY),
                mode: 'custom',
            };
        });
    }, []);

    const rotate = useCallback((deg: number) => {
        setVw(prev => {
            const r = ((prev.rotation + deg) % 360 + 360) % 360;
            const s = prev.mode === 'fit' ? fitScale(prev.natW, prev.natH, r) : prev.scale;
            const c = center(s, prev.natW, prev.natH, r);
            return { ...prev, rotation: r, scale: s, ...c };
        });
    }, [fitScale, center]);

    const handleToggleFavorite = useCallback(async () => {
        if (!onUpdateMetadata || favoriteBusy) return;
        setFavoriteBusy(true);
        try {
            await onUpdateMetadata(photo.hash, { favorite: !photo.favorite });
        } finally {
            setFavoriteBusy(false);
        }
    }, [favoriteBusy, onUpdateMetadata, photo.favorite, photo.hash]);

    // Keyboard
    useEffect(() => {
        const handler = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' && e.target instanceof Element && e.target.closest('input, select, textarea, [contenteditable="true"]')) return;
            switch (e.key) {
                case 'Escape':
                    if (editingMetadata) setEditingMetadata(false);
                    else onClose();
                    break;
                case 'ArrowLeft': if (index > 0) onIndexChange(index - 1); break;
                case 'ArrowRight': if (index < photos.length - 1) onIndexChange(index + 1); break;
                case 'f': case 'F': zoomFit(); break;
                case '1': zoom1to1(); break;
                case '=': case '+': zoomBy(1.25); break;
                case '-': zoomBy(0.8); break;
                case 'r': case 'R': rotate(e.shiftKey ? -90 : 90); break;
                case 'l': case 'L': rotate(-90); break;
                case 'h': case 'H': setVw(p => ({ ...p, flipH: !p.flipH })); break;
                case 'v': case 'V': setVw(p => ({ ...p, flipV: !p.flipV })); break;
                case 'i': case 'I': setDetailsOpen(o => !o); break;
                case 'Delete': case 'Backspace': if (onDelete) onDelete(photo.hash); break;
            }
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, [index, photos.length, photo, editingMetadata, onClose, onIndexChange, zoomFit, zoom1to1, zoomBy, rotate, onDelete]);

    // Mouse drag
    const onMouseDown = useCallback((e: React.MouseEvent) => {
        if (e.button !== 0) return;
        dragRef.current = { active: true, startX: e.clientX, startY: e.clientY, startPanX: vw.panX, startPanY: vw.panY };
        e.preventDefault();
    }, [vw.panX, vw.panY]);

    useEffect(() => {
        const onMove = (e: MouseEvent) => {
            const d = dragRef.current;
            if (!d.active) return;
            setVw(prev => ({
                ...prev,
                panX: d.startPanX + (e.clientX - d.startX),
                panY: d.startPanY + (e.clientY - d.startY),
                mode: 'custom',
            }));
        };
        const onUp = () => { dragRef.current.active = false; };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
    }, []);

    // Wheel zoom
    const onWheel = useCallback((e: React.WheelEvent) => {
        e.preventDefault();
        const vp = vpRef.current;
        if (!vp) return;
        const rect = vp.getBoundingClientRect();
        const cx = e.clientX - rect.left, cy = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.15 : 0.87;
        setVw(prev => {
            const newScale = Math.max(0.05, Math.min(20, prev.scale * factor));
            const ratio = newScale / prev.scale;
            return { ...prev, scale: newScale, panX: cx - ratio * (cx - prev.panX), panY: cy - ratio * (cy - prev.panY), mode: 'custom' };
        });
    }, []);

    // Double click toggle fit/1:1
    const onDblClick = useCallback(() => {
        if (vw.mode === 'fit' && vw.scale < 1) zoom1to1();
        else zoomFit();
    }, [vw.mode, vw.scale, zoom1to1, zoomFit]);

    // Build transform
    const isRotated = (vw.rotation % 180) !== 0;
    let tx = vw.panX, ty = vw.panY;
    if (isRotated) {
        if (vw.rotation === 90 || vw.rotation === -270) tx = vw.panX + vw.natH * vw.scale;
        if (vw.rotation === 270 || vw.rotation === -90) ty = vw.panY + vw.natW * vw.scale;
    }
    const sx = vw.flipH ? -vw.scale : vw.scale;
    const sy = vw.flipV ? -vw.scale : vw.scale;
    const ox = vw.flipH ? vw.natW : 0;
    const oy = vw.flipV ? vw.natH : 0;

    // Load full-size image from folder access
    const [imgSrc, setImgSrc] = useState('');
    useEffect(() => {
        setImgSrc('');
        if (photo.sourcePath) {
            getFileUrl(photo.sourcePath).then(setImgSrc).catch(() => {});
        }
    }, [photo.sourcePath, getFileUrl]);

    const mediaSize = vw.natW && vw.natH ? { width: vw.natW, height: vw.natH } : null;

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label={`Photo viewer: ${photo.name}`}
            className={`fixed inset-0 z-[60] flex bg-black ${narrow ? 'flex-col' : 'flex-row'}`}
        >
            {/* Image stage — never covered by details */}
            <div className={narrow
                ? (detailsOpen ? 'h-[42dvh] min-h-[180px] w-full shrink-0 relative flex flex-col' : 'flex-1 min-h-0 w-full relative flex flex-col')
                : 'flex-1 min-w-0 relative flex flex-col'
            }>
                {/* Stage top controls */}
                <div className="absolute top-3 right-3 z-20 flex items-center gap-2">
                    <button
                        type="button"
                        onClick={() => setDetailsOpen(o => !o)}
                        aria-label="Toggle details"
                        title="Toggle details (I)"
                        className={`flex h-9 w-9 items-center justify-center rounded-full border bg-black/70 backdrop-blur-sm transition-colors ${
                            detailsOpen
                                ? 'border-accent text-accent'
                                : 'border-white/15 text-white/70 hover:text-white'
                        }`}
                    >
                        <Info className="w-4 h-4" />
                    </button>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close image view"
                        title="Close (Esc)"
                        className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white/70 hover:text-white backdrop-blur-sm transition-colors"
                    >
                        <X className="w-4 h-4" />
                    </button>
                </div>

                {/* Prev / Next navigation */}
                {index > 0 && (
                    <button
                        type="button"
                        onClick={() => onIndexChange(index - 1)}
                        aria-label="Previous photo"
                        className="absolute left-3 top-1/2 -translate-y-1/2 z-10 text-white/50 hover:text-white"
                    >
                        <ChevronLeft className="w-8 h-8" />
                    </button>
                )}
                {index < photos.length - 1 && (
                    <button
                        type="button"
                        onClick={() => onIndexChange(index + 1)}
                        aria-label="Next photo"
                        className="absolute right-3 top-1/2 -translate-y-1/2 z-10 text-white/50 hover:text-white"
                    >
                        <ChevronRight className="w-8 h-8" />
                    </button>
                )}

                {/* Viewport */}
                <div
                    ref={vpRef}
                    className="flex-1 overflow-hidden relative cursor-grab active:cursor-grabbing"
                    onMouseDown={onMouseDown}
                    onWheel={onWheel}
                    onDoubleClick={onDblClick}
                >
                    {imgSrc && (
                        <img
                            ref={imgRef}
                            src={imgSrc}
                            alt={photo.name}
                            onLoad={handleImgLoad}
                            className="absolute select-none"
                            draggable={false}
                            style={{
                                transformOrigin: `${ox}px ${oy}px`,
                                transform: `translate(${tx}px,${ty}px) rotate(${vw.rotation}deg) scale(${sx},${sy})`,
                                width: vw.natW || undefined,
                                height: vw.natH || undefined,
                            }}
                        />
                    )}
                    {!imgSrc && (
                        <div className="flex items-center justify-center h-full text-[var(--fg-muted)]">
                            <p>No image data — photo is in reference mode</p>
                        </div>
                    )}
                </div>
            </div>

            {/* Non-overlay details section: side panel on desktop, scrollable section under image on narrow/mobile */}
            {detailsOpen && (
                <aside
                    data-details-placement={narrow ? 'below' : 'side'}
                    className={narrow
                        ? 'flex-1 min-h-0 w-full overflow-hidden flex flex-col bg-panel text-ink border-t border-line-subtle'
                        : 'w-80 h-full min-h-0 overflow-hidden flex flex-col bg-panel text-ink border-l border-line-subtle shrink-0'
                    }
                >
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
                        {narrow && (
                            <button
                                type="button"
                                onClick={() => setDetailsOpen(false)}
                                aria-label="Hide details"
                                className="p-2.5 mr-1 text-ink-muted hover:text-ink shrink-0"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        )}
                    </div>

                    <div className="min-h-0 flex-1 overflow-y-auto p-4 space-y-5">
                        <PhotoMetadataPanel
                            photo={photo}
                            mediaSize={mediaSize}
                            onUpdateMetadata={onUpdateMetadata}
                            editing={editingMetadata}
                            onEditingChange={setEditingMetadata}
                        />

                        {photo.faces && photo.faces.count > 0 && (
                            <CollapsibleSection
                                label="Faces"
                                open={sectionsOpen.faces}
                                onOpenChange={open => setSectionsOpen(prev => ({ ...prev, faces: open }))}
                                actions={<span className="text-[11px] text-ink-muted tabular-nums">{photo.faces.count}</span>}
                            >
                                <FaceCrops
                                    photo={photo}
                                    getFileUrl={getFileUrl}
                                    onFaceSearch={onFaceSearch}
                                />
                            </CollapsibleSection>
                        )}

                        <CollapsibleSection
                            label="View"
                            open={sectionsOpen.view}
                            onOpenChange={open => setSectionsOpen(prev => ({ ...prev, view: open }))}
                        >
                            <div className="grid grid-cols-4 gap-1">
                                <Btn onClick={zoomFit} active={vw.mode === 'fit'} title="Fit (F)"><Maximize className="w-3.5 h-3.5" /></Btn>
                                <Btn onClick={zoom1to1} active={vw.mode === '1:1'} title="1:1"><span className="text-xs font-mono">1:1</span></Btn>
                                <Btn onClick={() => zoomBy(0.8)} title="Zoom out (-)"><ZoomOut className="w-3.5 h-3.5" /></Btn>
                                <Btn onClick={() => zoomBy(1.25)} title="Zoom in (+)"><ZoomIn className="w-3.5 h-3.5" /></Btn>
                            </div>
                            <p className="text-xs text-ink-muted text-center tabular-nums mt-1">{Math.round(vw.scale * 100)}%</p>
                            <div className="grid grid-cols-4 gap-1 mt-1">
                                <Btn onClick={() => rotate(-90)} title="Rotate left (L)"><RotateCcw className="w-3.5 h-3.5" /></Btn>
                                <Btn onClick={() => rotate(90)} title="Rotate right (R)"><RotateCw className="w-3.5 h-3.5" /></Btn>
                                <Btn onClick={() => setVw(p => ({ ...p, flipH: !p.flipH }))} active={vw.flipH} title="Flip H"><FlipHorizontal className="w-3.5 h-3.5" /></Btn>
                                <Btn onClick={() => setVw(p => ({ ...p, flipV: !p.flipV }))} active={vw.flipV} title="Flip V"><FlipVertical className="w-3.5 h-3.5" /></Btn>
                            </div>
                        </CollapsibleSection>

                        {onDelete && (
                            <CollapsibleSection
                                label="Actions"
                                open={sectionsOpen.actions}
                                onOpenChange={open => setSectionsOpen(prev => ({ ...prev, actions: open }))}
                            >
                                <button
                                    type="button"
                                    onClick={() => onDelete(photo.hash)}
                                    className="flex items-center gap-2 text-xs text-danger hover:text-danger-hover transition-colors"
                                >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    Delete photo
                                </button>
                            </CollapsibleSection>
                        )}
                    </div>
                </aside>
            )}
        </div>
    );
}

function Btn({ onClick, active, title, className, children }: {
    onClick: () => void; active?: boolean; title: string; className?: string; children: React.ReactNode;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            title={title}
            className={`flex items-center justify-center p-2 rounded text-sm transition-colors ${
                active
                    ? 'bg-active text-ink border border-accent-border'
                    : 'text-ink-muted border border-transparent hover:text-ink hover:bg-hover'
            } ${className ?? ''}`}
        >
            {children}
        </button>
    );
}

function FaceCrops({ photo, getFileUrl, onFaceSearch }: {
    photo: PhotoEntry;
    getFileUrl: (path: string) => Promise<string>;
    onFaceSearch?: (embedding: Float32Array) => void;
}) {
    const faces = photo.faces!;
    return (
        <div className="flex flex-wrap gap-2">
            {faces.crops.map((cropPath, i) => (
                <FaceCropThumb
                    key={i}
                    cropPath={cropPath}
                    index={i}
                    score={faces.scores[i]}
                    embeddings={faces.embeddings}
                    getFileUrl={getFileUrl}
                    onFaceSearch={onFaceSearch}
                />
            ))}
        </div>
    );
}

function FaceCropThumb({ cropPath, index, score, embeddings, getFileUrl, onFaceSearch }: {
    cropPath: string;
    index: number;
    score: number;
    embeddings: Float32Array | null;
    getFileUrl: (path: string) => Promise<string>;
    onFaceSearch?: (embedding: Float32Array) => void;
}) {
    const [src, setSrc] = useState('');

    useEffect(() => {
        if (!cropPath) return;
        let cancelled = false;
        getFileUrl(cropPath).then(url => { if (!cancelled) setSrc(url); }).catch(() => {});
        return () => { cancelled = true; };
    }, [cropPath, getFileUrl]);

    const handleClick = () => {
        if (!onFaceSearch || !embeddings) return;
        const emb = embeddings.slice(index * EMBEDDING_DIM, (index + 1) * EMBEDDING_DIM);
        onFaceSearch(emb);
    };

    return (
        <button
            type="button"
            onClick={handleClick}
            title={`Face ${index + 1} (${(score * 100).toFixed(0)}%) — click to find similar`}
            className="w-10 h-10 rounded-full overflow-hidden border-2 border-white/20 hover:border-white/60 transition-colors"
        >
            {src ? (
                <img src={src} alt={`Face ${index + 1}`} className="w-full h-full object-cover" />
            ) : (
                <div className="w-full h-full bg-white/10 flex items-center justify-center text-[9px] text-white/40">
                    {index + 1}
                </div>
            )}
        </button>
    );
}
