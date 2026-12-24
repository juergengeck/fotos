import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  FlipHorizontal,
  FlipVertical,
  FolderOpen,
  Info,
  Maximize,
  RotateCcw,
  RotateCw,
  Star,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { FotosMetadataPatch } from '@refinio/fotos.core';
import { CollapsibleSection, PhotoMetadataPanel, type PhotoEntry } from '@refinio/fotos.ui';

interface LightboxProps {
  photos: PhotoEntry[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  onDelete?: (hash: string) => void;
  onUpdateMetadata?: (hash: string, patch: FotosMetadataPatch) => Promise<PhotoEntry | void> | void;
  onRevealInFileManager?: (relativePath: string) => void;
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
  scale: 1,
  panX: 0,
  panY: 0,
  rotation: 0,
  flipH: false,
  flipV: false,
  mode: 'fit',
  natW: 0,
  natH: 0,
};

export function Lightbox({
  photos,
  index,
  onIndexChange,
  onClose,
  onDelete,
  onUpdateMetadata,
  onRevealInFileManager,
  getFileUrl,
}: LightboxProps) {
  const photo = photos[index];
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [sectionsOpen, setSectionsOpen] = useState({ view: true, actions: true });
  const [editingMetadata, setEditingMetadata] = useState(false);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [mediaSrc, setMediaSrc] = useState('');
  const [vw, setVw] = useState<ViewState>(INITIAL_VIEW);

  const vpRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const dragRef = useRef({ active: false, startX: 0, startY: 0, startPanX: 0, startPanY: 0 });

  const isVideo = Boolean(photo?.mimeType?.startsWith('video/'));

  useEffect(() => {
    setVw(INITIAL_VIEW);
    setEditingMetadata(false);
  }, [index]);

  useEffect(() => {
    let cancelled = false;
    setMediaSrc('');
    if (photo?.sourcePath) {
      void getFileUrl(photo.sourcePath).then((url) => {
        if (!cancelled) setMediaSrc(url);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [photo?.sourcePath, getFileUrl]);

  const fitScale = useCallback((natW: number, natH: number, rotation: number) => {
    const vp = vpRef.current;
    if (!vp || !natW) return 1;
    const rotated = rotation % 180 !== 0;
    const imgW = rotated ? natH : natW;
    const imgH = rotated ? natW : natH;
    return Math.min(Math.max(vp.clientWidth - 24, 1) / imgW, Math.max(vp.clientHeight - 24, 1) / imgH, 1);
  }, []);

  const center = useCallback((scale: number, natW: number, natH: number, rotation: number) => {
    const vp = vpRef.current;
    if (!vp) return { panX: 0, panY: 0 };
    const rotated = rotation % 180 !== 0;
    const dispW = (rotated ? natH : natW) * scale;
    const dispH = (rotated ? natW : natH) * scale;
    return { panX: (vp.clientWidth - dispW) / 2, panY: (vp.clientHeight - dispH) / 2 };
  }, []);

  useEffect(() => {
    const vp = vpRef.current;
    if (!vp || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setVw((prev) => {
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
    setVw((prev) => {
      const s = fitScale(prev.natW, prev.natH, prev.rotation);
      const c = center(s, prev.natW, prev.natH, prev.rotation);
      return { ...prev, scale: s, ...c, mode: 'fit' };
    });
  }, [fitScale, center]);

  const zoom1to1 = useCallback(() => {
    setVw((prev) => {
      const c = center(1, prev.natW, prev.natH, prev.rotation);
      return { ...prev, scale: 1, ...c, mode: '1:1' };
    });
  }, [center]);

  const zoomBy = useCallback((factor: number) => {
    setVw((prev) => {
      const vp = vpRef.current;
      if (!vp) return prev;
      const cx = vp.clientWidth / 2;
      const cy = vp.clientHeight / 2;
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

  const rotate = useCallback(
    (deg: number) => {
      setVw((prev) => {
        const r = (((prev.rotation + deg) % 360) + 360) % 360;
        const s = prev.mode === 'fit' ? fitScale(prev.natW, prev.natH, r) : prev.scale;
        const c = center(s, prev.natW, prev.natH, r);
        return { ...prev, rotation: r, scale: s, ...c };
      });
    },
    [fitScale, center],
  );

  const handleToggleFavorite = useCallback(async () => {
    if (!photo || !onUpdateMetadata || favoriteBusy) return;
    setFavoriteBusy(true);
    try {
      await onUpdateMetadata(photo.hash, { favorite: !photo.favorite });
    } finally {
      setFavoriteBusy(false);
    }
  }, [favoriteBusy, onUpdateMetadata, photo]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' &&
        e.target instanceof Element &&
        e.target.closest('input, select, textarea, [contenteditable="true"]')
      ) {
        return;
      }
      switch (e.key) {
        case 'Escape':
          if (editingMetadata) setEditingMetadata(false);
          else onClose();
          break;
        case 'ArrowLeft':
          if (index > 0) onIndexChange(index - 1);
          break;
        case 'ArrowRight':
          if (index < photos.length - 1) onIndexChange(index + 1);
          break;
        case 'f':
        case 'F':
          zoomFit();
          break;
        case '1':
          zoom1to1();
          break;
        case '=':
        case '+':
          zoomBy(1.25);
          break;
        case '-':
          zoomBy(0.8);
          break;
        case 'r':
        case 'R':
          rotate(e.shiftKey ? -90 : 90);
          break;
        case 'l':
        case 'L':
          rotate(-90);
          break;
        case 'i':
        case 'I':
          setDetailsOpen((o) => !o);
          break;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [index, photos.length, editingMetadata, onClose, onIndexChange, zoomFit, zoom1to1, zoomBy, rotate]);

  const onMouseDown = useCallback(
    (e: React.MouseEvent) => {
      if (isVideo || e.button !== 0) return;
      dragRef.current = { active: true, startX: e.clientX, startY: e.clientY, startPanX: vw.panX, startPanY: vw.panY };
      e.preventDefault();
    },
    [isVideo, vw.panX, vw.panY],
  );

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const d = dragRef.current;
      if (!d.active) return;
      setVw((prev) => ({
        ...prev,
        panX: d.startPanX + (e.clientX - d.startX),
        panY: d.startPanY + (e.clientY - d.startY),
        mode: 'custom',
      }));
    };
    const onUp = () => {
      dragRef.current.active = false;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const onWheel = useCallback(
    (e: React.WheelEvent) => {
      if (isVideo) return;
      const vp = vpRef.current;
      if (!vp) return;
      const rect = vp.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 0.87;
      setVw((prev) => {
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
    },
    [isVideo],
  );

  if (!photo) return null;

  const isRotated = vw.rotation % 180 !== 0;
  let tx = vw.panX;
  let ty = vw.panY;
  if (isRotated) {
    if (vw.rotation === 90) tx = vw.panX + vw.natH * vw.scale;
    if (vw.rotation === 270) ty = vw.panY + vw.natW * vw.scale;
  }
  const sx = vw.flipH ? -vw.scale : vw.scale;
  const sy = vw.flipV ? -vw.scale : vw.scale;
  const ox = vw.flipH ? vw.natW : 0;
  const oy = vw.flipV ? vw.natH : 0;
  const mediaSize = vw.natW && vw.natH ? { width: vw.natW, height: vw.natH } : null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Photo viewer: ${photo.name}`}
      className="fixed inset-0 z-50 flex bg-black"
    >
      <div className="relative flex flex-1 min-w-0 flex-col">
        <div className="absolute top-3 right-3 z-20 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setDetailsOpen((o) => !o)}
            title="Toggle details (I)"
            className={`flex h-9 w-9 items-center justify-center rounded-full border bg-black/70 backdrop-blur-sm transition-colors ${
              detailsOpen ? 'border-accent text-accent' : 'border-white/15 text-white/75 hover:text-white'
            }`}
          >
            <Info className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            title="Close (Esc)"
            className="flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-black/70 text-white/75 hover:text-white backdrop-blur-sm transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {index > 0 && (
          <button
            type="button"
            onClick={() => onIndexChange(index - 1)}
            aria-label="Previous photo"
            className="absolute left-3 top-1/2 -translate-y-1/2 z-10 rounded-full bg-black/50 p-1.5 text-white/70 hover:text-white"
          >
            <ChevronLeft className="h-7 w-7" />
          </button>
        )}

        {index < photos.length - 1 && (
          <button
            type="button"
            onClick={() => onIndexChange(index + 1)}
            aria-label="Next photo"
            className="absolute right-3 top-1/2 -translate-y-1/2 z-10 rounded-full bg-black/50 p-1.5 text-white/70 hover:text-white"
          >
            <ChevronRight className="h-7 w-7" />
          </button>
        )}

        <div
          ref={vpRef}
          className={`relative flex-1 overflow-hidden ${isVideo ? 'flex items-center justify-center p-6' : 'cursor-grab active:cursor-grabbing'}`}
          onMouseDown={onMouseDown}
          onWheel={onWheel}
          onDoubleClick={() => {
            if (!isVideo) {
              if (vw.mode === 'fit' && vw.scale < 1) zoom1to1();
              else zoomFit();
            }
          }}
        >
          {mediaSrc && isVideo && (
            <video src={mediaSrc} controls autoPlay className="max-h-full max-w-full rounded" />
          )}
          {mediaSrc && !isVideo && (
            <img
              ref={imgRef}
              src={mediaSrc}
              alt={photo.name}
              onLoad={handleImgLoad}
              draggable={false}
              className="absolute select-none"
              style={{
                transformOrigin: `${ox}px ${oy}px`,
                transform: `translate(${tx}px,${ty}px) rotate(${vw.rotation}deg) scale(${sx},${sy})`,
                width: vw.natW || undefined,
                height: vw.natH || undefined,
              }}
            />
          )}
          {!mediaSrc && (
            <div className="flex h-full items-center justify-center text-sm text-white/40">Loading media…</div>
          )}
        </div>
      </div>

      {detailsOpen && (
        <aside className="flex h-full w-80 shrink-0 flex-col border-l border-line-subtle bg-panel text-ink">
          <div className="flex items-center border-b border-line-subtle">
            <div className="min-w-0 flex-1 px-3 py-2.5">
              <div className="truncate text-xs font-medium uppercase tracking-wide text-ink" title={photo.name}>
                {photo.name}
              </div>
              <div className="mt-0.5 text-xs tabular-nums text-ink-muted">
                {index + 1} of {photos.length}
              </div>
            </div>
            {onUpdateMetadata && (
              <button
                type="button"
                disabled={favoriteBusy}
                onClick={() => {
                  void handleToggleFavorite();
                }}
                title={photo.favorite ? 'Remove from favorites' : 'Add to favorites'}
                className="mr-1 p-2 text-ink-muted hover:text-ink disabled:opacity-40"
              >
                <Star className={`h-4 w-4 ${photo.favorite ? 'fill-amber-400 text-amber-400' : ''}`} />
              </button>
            )}
          </div>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
            <PhotoMetadataPanel
              photo={photo}
              mediaSize={mediaSize}
              onUpdateMetadata={onUpdateMetadata}
              editing={editingMetadata}
              onEditingChange={setEditingMetadata}
            />

            {!isVideo && (
              <CollapsibleSection
                label="View"
                open={sectionsOpen.view}
                onOpenChange={(open) => setSectionsOpen((prev) => ({ ...prev, view: open }))}
              >
                <div className="grid grid-cols-4 gap-1">
                  <ToolBtn onClick={zoomFit} active={vw.mode === 'fit'} title="Fit (F)">
                    <Maximize className="h-3.5 w-3.5" />
                  </ToolBtn>
                  <ToolBtn onClick={zoom1to1} active={vw.mode === '1:1'} title="1:1">
                    <span className="font-mono text-xs">1:1</span>
                  </ToolBtn>
                  <ToolBtn onClick={() => zoomBy(0.8)} title="Zoom out (-)">
                    <ZoomOut className="h-3.5 w-3.5" />
                  </ToolBtn>
                  <ToolBtn onClick={() => zoomBy(1.25)} title="Zoom in (+)">
                    <ZoomIn className="h-3.5 w-3.5" />
                  </ToolBtn>
                </div>
                <p className="mt-1 text-center text-xs tabular-nums text-ink-muted">{Math.round(vw.scale * 100)}%</p>
                <div className="mt-1 grid grid-cols-4 gap-1">
                  <ToolBtn onClick={() => rotate(-90)} title="Rotate left (L)">
                    <RotateCcw className="h-3.5 w-3.5" />
                  </ToolBtn>
                  <ToolBtn onClick={() => rotate(90)} title="Rotate right (R)">
                    <RotateCw className="h-3.5 w-3.5" />
                  </ToolBtn>
                  <ToolBtn onClick={() => setVw((p) => ({ ...p, flipH: !p.flipH }))} active={vw.flipH} title="Flip horizontal">
                    <FlipHorizontal className="h-3.5 w-3.5" />
                  </ToolBtn>
                  <ToolBtn onClick={() => setVw((p) => ({ ...p, flipV: !p.flipV }))} active={vw.flipV} title="Flip vertical">
                    <FlipVertical className="h-3.5 w-3.5" />
                  </ToolBtn>
                </div>
              </CollapsibleSection>
            )}

            <CollapsibleSection
              label="Desktop Actions"
              open={sectionsOpen.actions}
              onOpenChange={(open) => setSectionsOpen((prev) => ({ ...prev, actions: open }))}
            >
              <div className="space-y-2">
                {onRevealInFileManager && photo.sourcePath && (
                  <button
                    type="button"
                    onClick={() => onRevealInFileManager(photo.sourcePath!)}
                    className="flex w-full items-center gap-2 rounded-md border border-line-subtle bg-subtle px-2.5 py-1.5 text-xs text-ink-secondary hover:bg-hover hover:text-ink"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    Reveal in File Manager
                  </button>
                )}
                {onDelete && (
                  <button
                    type="button"
                    onClick={() => onDelete(photo.hash)}
                    className="flex w-full items-center gap-2 rounded-md border border-danger-border bg-danger-soft px-2.5 py-1.5 text-xs text-danger hover:text-danger-hover"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Move to Trash
                  </button>
                )}
              </div>
            </CollapsibleSection>
          </div>
        </aside>
      )}
    </div>
  );
}

function ToolBtn({
  onClick,
  active,
  title,
  children,
}: {
  onClick: () => void;
  active?: boolean;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`flex items-center justify-center rounded p-2 text-sm transition-colors ${
        active
          ? 'border border-accent-border bg-active text-ink'
          : 'border border-transparent text-ink-muted hover:bg-hover hover:text-ink'
      }`}
    >
      {children}
    </button>
  );
}
